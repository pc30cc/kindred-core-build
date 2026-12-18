// WebYar widget bridge: the Iran route (owner, 2026-12-18).
//
// Some Iranian sites do not answer outside Iran. The widget bridge worker on
// host.respok.app tunnels only those through this relay, on a server inside
// Iran. It is an HTTPS CONNECT proxy, nothing more:
//
// - TLS with its own self-signed certificate; the worker pins its SHA-256.
// - Only the worker's server (RELAY_ALLOWED_IPS) may connect; anyone else is
//   dropped before TLS.
// - Every CONNECT carries `Proxy-Authorization: Bearer <token>`; the token is
//   compared in constant time with /etc/webyar-bridge-relay/token.
// - Port 443 only, a public host name only. The name is resolved HERE and
//   every answer must be a public unicast address (never this server, its
//   network, a private, loopback, link-local or reserved range), so the relay
//   can never reach this server's own services.
// - Limits: RELAY_MAX_TUNNELS open tunnels, 90 s idle, 10 s to connect.
//
// No dependency beyond Node. Logs one line per refused or failed tunnel,
// never the token.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import net from 'node:net';
import { lookup } from 'node:dns/promises';

const env = process.env;
const port = Number(env.RELAY_PORT || 8790);
const allowed = new Set((env.RELAY_ALLOWED_IPS || '').split(/[\s,]+/).filter(Boolean));
const ownIps = (env.RELAY_OWN_IPS || '').split(/[\s,]+/).filter(Boolean);
const maxTunnels = Number(env.RELAY_MAX_TUNNELS || 64);
const dir = env.RELAY_DIR || '/etc/webyar-bridge-relay';
const token = readFileSync(`${dir}/token`, 'utf8').trim();
if (token.length < 32) throw new Error('token too short');
if (!allowed.size) throw new Error('RELAY_ALLOWED_IPS is empty');
const tokenHash = createHash('sha256').update(token).digest();

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const ip of ownIps) blocked.addAddress(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const v6Reserved = new net.BlockList();
for (const [address, prefix] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]]) v6Reserved.addSubnet(address, prefix, 'ipv6');
const isPublic = (address, family) => family === 4
  ? !blocked.check(address, 'ipv4')
  : publicV6.check(address, 'ipv6') && !v6Reserved.check(address, 'ipv6') && !blocked.check(address, 'ipv6');

const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const peer = (socket) => (socket.remoteAddress || '').replace(/^::ffff:/, '');
const log = (...parts) => console.log(new Date().toISOString(), ...parts);
let open = 0;

const server = createServer({
  key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`), minVersion: 'TLSv1.2',
}, (_req, res) => { res.writeHead(405); res.end(); });
// Drop anyone but the worker's server before the TLS handshake.
server.on('connection', socket => { if (!allowed.has(peer(socket))) socket.destroy(); });
server.on('connect', async (req, client, head) => {
  const deny = (code, why) => { log('refused', peer(client), why); client.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); };
  client.on('error', () => {});
  const auth = String(req.headers['proxy-authorization'] || '').replace(/^Bearer\s+/i, '');
  if (!timingSafeEqual(createHash('sha256').update(auth).digest(), tokenHash)) return deny('407 Proxy Authentication Required', 'token');
  const match = /^([^:\s]+):(\d+)$/.exec(req.url || '');
  const host = match?.[1].toLowerCase();
  if (!match || match[2] !== '443' || !host || !hostPattern.test(host)) return deny('403 Forbidden', 'target');
  if (open >= maxTunnels) return deny('503 Service Unavailable', 'busy');
  let answers;
  try { answers = await lookup(host, { all: true }); } catch { return deny('502 Bad Gateway', `dns ${host}`); }
  if (!answers.length || answers.some(a => !isPublic(a.address, a.family))) return deny('403 Forbidden', `address ${host}`);
  open++;
  let closed = false;
  const done = () => { if (!closed) { closed = true; open--; } };
  const upstream = net.connect({ host: answers[0].address, family: answers[0].family, port: 443 });
  const connectTimer = setTimeout(() => { log('timeout', host); upstream.destroy(); client.end('HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n'); }, 10_000);
  upstream.setTimeout(90_000, () => upstream.destroy());
  client.setTimeout(90_000, () => client.destroy());
  let connected = false;
  upstream.on('error', () => { if (connected) client.destroy(); else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); });
  upstream.on('close', () => { clearTimeout(connectTimer); done(); client.destroy(); });
  client.on('close', () => { done(); upstream.destroy(); });
  upstream.once('connect', () => {
    clearTimeout(connectTimer);
    connected = true;
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    client.pipe(upstream); upstream.pipe(client);
  });
});
server.on('tlsClientError', () => {});
server.listen(port, () => log('listening', port, 'allowed', [...allowed].join(',')));
