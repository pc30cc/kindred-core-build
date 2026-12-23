// @vitest-environment node
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { macRouteConfig, openIranTunnel, relayAgents, startBridgeEgress, viaMacHost, type RelayRoute } from '../../../worker/widget-bridge/egress.js';
import { pageHasWidgetTrace } from '../../../worker/widget-bridge/adapters.js';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

describe('widget bridge Mac route: worker side', () => {
  it('reads the hub settings only when every part is there', () => {
    const env = { WIDGET_BRIDGE_MAC_RELAY_URL: 'https://10.0.1.1:8792', WIDGET_BRIDGE_MAC_RELAY_TOKEN: 't'.repeat(48), WIDGET_BRIDGE_MAC_RELAY_SHA256: 'cd'.repeat(32) };
    expect(macRouteConfig(env)).toEqual({ host: '10.0.1.1', port: 8792, token: 't'.repeat(48), sha256: 'cd'.repeat(32) });
    expect(macRouteConfig({ ...env, WIDGET_BRIDGE_MAC_RELAY_TOKEN: '' })).toBeNull();
    // The Iran settings never make a Mac route.
    expect(macRouteConfig({ WIDGET_BRIDGE_IRAN_RELAY_URL: env.WIDGET_BRIDGE_MAC_RELAY_URL, WIDGET_BRIDGE_IRAN_RELAY_TOKEN: 't'.repeat(48), WIDGET_BRIDGE_IRAN_RELAY_SHA256: 'cd'.repeat(32) })).toBeNull();
  });

  it('sends every connection through the chosen relay, with no direct attempt and no fallback', async () => {
    const route: RelayRoute = { host: '10.0.1.1', port: 8792, token: 't'.repeat(48), sha256: 'cd'.repeat(32) };
    const direct = vi.fn(async () => { throw new Error('must not be called'); });
    const tunnel = vi.fn(async () => { throw new Error('mac_closed'); });
    const egress = await startBridgeEgress({ only: route, direct, tunnel, resolve: (async () => [{ address: '93.184.216.34', family: 4 }]) as never });
    closers.push(() => egress.close());
    const status = await new Promise<string>(resolve => {
      const socket = net.connect(Number(new URL(egress.url).port), '127.0.0.1', () => socket.write('CONNECT shop.example.ir:443 HTTP/1.1\r\nHost: shop.example.ir:443\r\n\r\n'));
      let data = ''; socket.on('data', chunk => { data += chunk; }); socket.on('close', () => resolve(data.split('\r\n')[0]));
    });
    expect(status).toBe('HTTP/1.1 403 Forbidden');
    expect(tunnel).toHaveBeenCalledWith(route, 'shop.example.ir');
    expect(direct).not.toHaveBeenCalled();
    // Private targets are still refused before any relay is asked.
    tunnel.mockClear();
    const privateEgress = await startBridgeEgress({ only: route, tunnel, resolve: (async () => [{ address: '10.0.0.5', family: 4 }]) as never });
    closers.push(() => privateEgress.close());
    await new Promise<void>(resolve => {
      const socket = net.connect(Number(new URL(privateEgress.url).port), '127.0.0.1', () => socket.write('CONNECT inside.example.com:443 HTTP/1.1\r\n\r\n'));
      socket.on('data', () => {}); socket.on('close', () => resolve());
    });
    expect(tunnel).not.toHaveBeenCalled();
  });
});

describe('widget bridge Mac route: only the hosts that refuse the servers', () => {
  it('sends Goftino through the Mac and the site itself as usual', async () => {
    expect(viaMacHost('goftino.com')).toBe(true);
    expect(viaMacHost('www.goftino.com')).toBe(true);
    // Goftino's script and socket hosts answer the servers: never slowed by the Mac.
    expect(viaMacHost('cdn2.goftino.com')).toBe(false);
    expect(viaMacHost('ws5.goftino.com')).toBe(false);
    expect(viaMacHost('notgoftino.com')).toBe(false);
    expect(viaMacHost('shop.example.ir')).toBe(false);
    const route: RelayRoute = { host: '10.0.1.1', port: 8792, token: 't'.repeat(48), sha256: 'cd'.repeat(32) };
    const tunnel = vi.fn(async () => { throw new Error('mac_closed'); });
    const direct = vi.fn(async () => { throw new Error('direct_timeout'); });
    const egress = await startBridgeEgress({ only: route, onlyHosts: viaMacHost, tunnel, direct, resolve: (async () => [{ address: '93.184.216.34', family: 4 }]) as never });
    closers.push(() => egress.close());
    const ask = (authority: string) => new Promise<void>(resolve => {
      const socket = net.connect(Number(new URL(egress.url).port), '127.0.0.1', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\n\r\n`));
      socket.on('data', () => {}); socket.on('close', () => resolve());
    });
    await ask('www.goftino.com:443');
    expect(tunnel).toHaveBeenCalledWith(route, 'www.goftino.com');
    expect(direct).not.toHaveBeenCalled();
    tunnel.mockClear();
    await ask('shop.example.ir:443');
    expect(direct).toHaveBeenCalledTimes(1);
    expect(tunnel).not.toHaveBeenCalled();
  });
});

describe('widget bridge: a page without any widget trace', () => {
  const run = (html: string, globals: Record<string, unknown> = {}) => {
    const g = globalThis as Record<string, unknown>;
    const saved = { document: g.document, ...Object.fromEntries(Object.keys(globals).map(k => [k, g[k]])) };
    Object.assign(g, { document: { documentElement: { outerHTML: html } } }, globals);
    try { return pageHasWidgetTrace(); } finally { Object.assign(g, saved); }
  };
  it('gives up only when nothing points at a chat widget or a tag manager', () => {
    expect(run('<html><body>shop</body></html>')).toBe(false);
    expect(run('<script type="rocketlazyloadscript" src="https://www.goftino.com/widget/abc"></script>')).toBe(true);
    expect(run('<script src="https://www.googletagmanager.com/gtm.js?id=GTM-X"></script>')).toBe(true);
    expect(run('<script src="https://app.webyar.ai/widget/loader.js"></script>')).toBe(true);
    expect(run('<p>x</p>', { $crisp: [] })).toBe(true);
  });
});

const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const freePort = () => new Promise<number>(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });

describe.skipIf(!hasOpenssl)('widget bridge Mac route: hub and agent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mac-route-'));
  const children: ChildProcess[] = [];
  let route: RelayRoute;
  const hubDir = join(dir, 'hub');
  beforeAll(async () => {
    execFileSync('mkdir', ['-p', hubDir]);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', join(hubDir, 'key.pem'),
      '-out', join(hubDir, 'cert.pem'), '-days', '1', '-subj', '/CN=webyar-bridge-mac-hub'], { stdio: 'ignore' });
    const sha256 = new X509Certificate(readFileSync(join(hubDir, 'cert.pem'))).fingerprint256.replace(/:/g, '').toLowerCase();
    const workerToken = randomBytes(32).toString('hex');
    const agentToken = randomBytes(32).toString('hex');
    writeFileSync(join(hubDir, 'worker-token'), workerToken);
    writeFileSync(join(hubDir, 'agent.sha256'), createHash('sha256').update(agentToken).digest('hex'));
    writeFileSync(join(dir, 'agent-token'), agentToken);
    const [workerPort, agentPort] = [await freePort(), await freePort()];
    const node = process.execPath;
    children.push(spawn(node, ['deploy/bridge-mac-route/hub.mjs'], { stdio: 'ignore', env: { ...process.env, HUB_DIR: hubDir, HUB_WORKER_HOST: '127.0.0.1',
      HUB_WORKER_PORT: String(workerPort), HUB_AGENT_PORT: String(agentPort), HUB_WORKER_NETWORK: '127.0.0.0/8' } }));
    await new Promise(resolve => setTimeout(resolve, 500));
    children.push(spawn(node, ['deploy/bridge-mac-route/agent.mjs'], { stdio: 'ignore', env: { ...process.env, AGENT_HUB_URL: `https://127.0.0.1:${agentPort}`,
      AGENT_HUB_SHA256: sha256, AGENT_TOKEN_FILE: join(dir, 'agent-token'), AGENT_IDLE: '3' } }));
    route = { host: '127.0.0.1', port: workerPort, token: workerToken, sha256 };
  }, 20000);
  afterAll(() => { for (const child of children) child.kill(); rmSync(dir, { recursive: true, force: true }); });

  const waitAgents = async (want: number) => {
    for (let i = 0; i < 50; i++) { if (await relayAgents(route) >= want) return true; await new Promise(r => setTimeout(r, 100)); }
    return false;
  };

  it('counts the connections the Mac keeps waiting, only for the worker’s token and pin', async () => {
    expect(await waitAgents(3)).toBe(true);
    expect(await relayAgents({ ...route, token: 'x'.repeat(64) })).toBe(0);
    expect(await relayAgents({ ...route, sha256: 'ab'.repeat(32) })).toBe(0);
  });

  it('hands a CONNECT to the Mac, which refuses what is not a public site, and replaces the connection used', async () => {
    expect(await waitAgents(3)).toBe(true);
    // The hub refuses a name that is not a public host before asking the Mac.
    await expect(openIranTunnel(route, 'localhost')).rejects.toThrow('iran_route_refused');
    // A name the Mac cannot resolve to a public address: the Mac answers ERR.
    await expect(openIranTunnel(route, 'nothing.invalid')).rejects.toThrow('iran_route_refused');
    await expect(openIranTunnel({ ...route, token: 'y'.repeat(64) }, 'example.com')).rejects.toThrow('iran_route_refused');
    expect(await waitAgents(3)).toBe(true);
  });
});
