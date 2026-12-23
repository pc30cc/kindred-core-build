import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { lookup } from 'node:dns/promises';
import { isBlockedHostname, isBlockedIpAddress, isSafeOutboundUrl, normalizeHostname } from '../../shared/net/hostGuard.js';

/** Resolve ONCE, validate every answer, then connect to the validated IP.
 * This prevents Chromium doing a second DNS lookup after a safe preflight.
 */
export async function publicDestination(authority: string, resolve = lookup) {
  const url = new URL(`https://${authority}`);
  if (url.port && url.port !== '443') throw new Error('blocked_destination');
  if (!isSafeOutboundUrl(url.toString()) || url.pathname !== '/' || url.search || url.hash) throw new Error('blocked_destination');
  const host = normalizeHostname(url.hostname);
  if (isBlockedHostname(host)) throw new Error('blocked_destination');
  const answers = await resolve(host, { all: true });
  if (!answers.length || answers.some(a => isBlockedIpAddress(a.address, a.family))) throw new Error('blocked_destination');
  return { address: answers[0].address, family: answers[0].family };
}

/**
 * The Iran route (owner, 2026-12-18): some Iranian sites do not answer outside
 * Iran. When a site's address does not take a connection from here, the
 * egress tunnels that host through the relay on WebYar's server in Iran
 * (`deploy/bridge-iran-relay/`), and keeps doing so for that host while the
 * worker runs. Everything else goes direct, as before.
 */
export interface IranRoute { host: string; port: number; token: string; sha256: string }
/**
 * A relay the worker tunnels through: the Iran relay, or the hub of the Mac
 * route (`deploy/bridge-mac-route/`, owner 2026-12-21), which speaks the same
 * protocol (pinned TLS, then an authenticated CONNECT).
 */
export type RelayRoute = IranRoute;

/** Read from the worker's environment; null (no Iran route) when any part is missing. */
export function iranRouteConfig(env: NodeJS.ProcessEnv = process.env): IranRoute | null {
  return relayRouteConfig(env, 'IRAN');
}

/** The Mac route's hub: WIDGET_BRIDGE_MAC_RELAY_URL, _TOKEN and _SHA256; null when any part is missing. */
export function macRouteConfig(env: NodeJS.ProcessEnv = process.env): RelayRoute | null {
  return relayRouteConfig(env, 'MAC');
}

function relayRouteConfig(env: NodeJS.ProcessEnv, name: 'IRAN' | 'MAC'): RelayRoute | null {
  const url = env[`WIDGET_BRIDGE_${name}_RELAY_URL`]?.trim();
  const token = env[`WIDGET_BRIDGE_${name}_RELAY_TOKEN`]?.trim();
  const sha256 = env[`WIDGET_BRIDGE_${name}_RELAY_SHA256`]?.trim().replace(/:/g, '').toLowerCase();
  if (!url || !token || token.length < 32 || !sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.username) return null;
    return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || 443), token, sha256 };
  } catch { return null; }
}

/**
 * A tunnel to `host:443` through the relay: TLS to the relay, its certificate
 * pinned by SHA-256 (it is self-signed), then an authenticated CONNECT. The
 * token is written only after the pin matched.
 */
export function openIranTunnel(route: IranRoute, host: string, timeoutMs = 15_000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: route.host, port: route.port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
    let settled = false;
    let buffer = Buffer.alloc(0);
    const fail = (code: string) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); reject(new Error(code)); };
    const timer = setTimeout(() => fail('iran_route_timeout'), timeoutMs);
    socket.once('error', () => fail('iran_route_failed'));
    socket.once('close', () => fail('iran_route_failed'));
    socket.once('secureConnect', () => {
      const pin = socket.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase();
      if (pin !== route.sha256) return fail('iran_route_untrusted');
      socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: Bearer ${route.token}\r\n\r\n`);
    });
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) { if (buffer.length > 8192) fail('iran_route_failed'); return; }
      socket.off('data', onData);
      if (!/^HTTP\/1\.[01] 200 /.test(buffer.subarray(0, end).toString('latin1'))) return fail('iran_route_refused');
      const rest = buffer.subarray(end + 4);
      if (rest.length) socket.unshift(rest);
      settled = true; clearTimeout(timer);
      socket.removeAllListeners('close'); socket.removeAllListeners('error');
      resolve(socket);
    };
    socket.on('data', onData);
  });
}

/**
 * Hosts that refuse the bridge's servers and answer the owner's Mac
 * (Goftino's firewall, 2026-12-21): the Mac route sends only these through
 * the Mac. Exact names, not subdomains: Goftino's chat script and its sockets
 * (cdn2.goftino.com, ws5.goftino.com) answer the servers in under a second,
 * and through the Mac the script alone took 11 s, so the launcher showed but
 * the chat never opened in time (2026-12-23, inachand.com).
 */
export const MAC_ROUTE_HOSTS = ['goftino.com', 'www.goftino.com'];
export const viaMacHost = (host: string) => MAC_ROUTE_HOSTS.includes(host);

/**
 * How many of the Mac's connections wait at the hub (`GET /status`, same pin
 * and token as a tunnel); 0 when the hub cannot be asked.
 */
export function relayAgents(route: RelayRoute, timeoutMs = 5000): Promise<number> {
  return new Promise(resolve => {
    const socket = tls.connect({ host: route.host, port: route.port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
    let data = '';
    const done = (n: number) => { clearTimeout(timer); socket.destroy(); resolve(n); };
    const timer = setTimeout(() => done(0), timeoutMs);
    socket.once('error', () => done(0));
    socket.once('secureConnect', () => {
      const pin = socket.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase();
      if (pin !== route.sha256) return done(0);
      socket.write(`GET /status HTTP/1.1\r\nHost: ${route.host}\r\nAuthorization: Bearer ${route.token}\r\nConnection: close\r\n\r\n`);
    });
    socket.on('data', chunk => { data += chunk.toString('latin1'); if (data.length > 8192) done(0); });
    socket.once('end', () => {
      if (!/^HTTP\/1\.[01] 200 /.test(data)) return done(0);
      try {
        const agents = Number(JSON.parse(/\{[^{}]*\}/.exec(data.slice(data.indexOf('\r\n\r\n') + 4))?.[0] ?? '{}').agents);
        done(Number.isInteger(agents) && agents > 0 ? agents : 0);
      } catch { done(0); }
    });
  });
}

/** A direct connection to the validated address, or an error after timeoutMs. */
function connectDirect(address: string, family: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, family, port: 443 });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('direct_timeout')); }, timeoutMs);
    socket.once('error', err => { clearTimeout(timer); socket.destroy(); reject(err); });
    socket.once('connect', () => { clearTimeout(timer); socket.removeAllListeners('error'); resolve(socket); });
  });
}

export interface BridgeEgressOptions {
  iran?: IranRoute | null;
  /**
   * Every connection through this relay and nothing else (the route a
   * workspace chose: Iran or the Mac). No direct attempt, no fallback: a
   * failure fails the connection.
   */
  only?: RelayRoute | null;
  /**
   * With `only`: just these hosts go through it, and every other host as
   * usual (direct, Iran as a fallback). The Mac route sends only the hosts
   * that refuse the servers (Goftino's) through the Mac, so the sites
   * themselves load at the server's speed and never depend on the Mac.
   */
  onlyHosts?: (host: string) => boolean;
  /** How long a direct connection may take before the Iran route is tried. */
  directTimeoutMs?: number;
  tunnel?: (route: IranRoute, host: string) => Promise<net.Socket>;
  direct?: (address: string, family: number, timeoutMs: number) => Promise<net.Socket>;
  resolve?: typeof lookup;
  /** Told once for each host that starts going through Iran. */
  onIranHost?: (host: string) => void;
}

/** HTTPS/WSS only, for the page AND its frames, scripts, redirects and APIs. */
export async function startBridgeEgress(options: BridgeEgressOptions = {}) {
  const { iran = null, only = null, onlyHosts, directTimeoutMs = 10_000, tunnel = openIranTunnel, direct = connectDirect, resolve = lookup, onIranHost } = options;
  const sockets = new Set<net.Socket>();
  // Hosts that answered only through Iran; bounded, oldest dropped first.
  const viaIran = new Set<string>();
  const remember = (host: string) => {
    if (viaIran.has(host)) return;
    if (viaIran.size >= 5000) viaIran.delete(viaIran.values().next().value!);
    viaIran.add(host);
    onIranHost?.(host);
  };
  const server = http.createServer((_req, res) => { res.writeHead(403); res.end(); });
  server.on('connect', async (req, client, head) => {
    const socket = client as net.Socket;
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    socket.setTimeout(90_000, () => socket.destroy());
    socket.on('error', () => {});
    try {
      const { address, family } = await publicDestination(req.url || '', resolve);
      const host = normalizeHostname(new URL(`https://${req.url}`).hostname);
      if (socket.destroyed) return;
      let upstream: net.Socket;
      if (only && (!onlyHosts || onlyHosts(host))) upstream = await tunnel(only, host);
      else if (iran && viaIran.has(host)) upstream = await tunnel(iran, host);
      else {
        try { upstream = await direct(address, family, directTimeoutMs); }
        catch (err) {
          if (!iran) throw err;
          upstream = await tunnel(iran, host);
          remember(host);
        }
      }
      if (socket.destroyed) { upstream.destroy(); return; }
      sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream));
      upstream.setTimeout(90_000, () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream); upstream.pipe(socket);
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    viaIran: () => [...viaIran],
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
