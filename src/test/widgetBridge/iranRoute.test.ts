import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { iranRouteConfig, startBridgeEgress, type IranRoute } from '../../../worker/widget-bridge/egress.js';

const route: IranRoute = { host: '185.213.167.216', port: 8790, token: 'x'.repeat(48), sha256: 'a'.repeat(64) };
const dns = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

/** A local server that answers "pong" to anything, standing in for the site. */
async function site() {
  const server = net.createServer(socket => socket.on('data', () => socket.end('pong')));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const port = (server.address() as net.AddressInfo).port;
  return () => new Promise<net.Socket>(resolve => { const s = net.connect(port, '127.0.0.1', () => resolve(s)); });
}

/** CONNECT through the egress and say "ping"; returns the status line and the answer. */
function through(proxyUrl: string, authority: string) {
  return new Promise<{ status: string; body: string }>(resolve => {
    const { port } = new URL(proxyUrl);
    const socket = net.connect(Number(port), '127.0.0.1', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let data = '';
    socket.on('data', chunk => {
      data += chunk.toString();
      if (data.includes('\r\n\r\n') && data.startsWith('HTTP/1.1 200') && !data.includes('pong') && !data.includes('ping-sent')) { data += 'ping-sent'; socket.write('ping'); }
    });
    socket.on('close', () => {
      const [head, ...rest] = data.replace('ping-sent', '').split('\r\n\r\n');
      resolve({ status: head.split('\r\n')[0], body: rest.join('') });
    });
  });
}

describe('widget bridge Iran route', () => {
  it('reads its settings only when every part is there', () => {
    expect(iranRouteConfig({})).toBeNull();
    const env = { WIDGET_BRIDGE_IRAN_RELAY_URL: 'https://185.213.167.216:8790', WIDGET_BRIDGE_IRAN_RELAY_TOKEN: 'x'.repeat(48), WIDGET_BRIDGE_IRAN_RELAY_SHA256: 'AB:'.repeat(31) + 'AB' };
    expect(iranRouteConfig(env)).toEqual({ host: '185.213.167.216', port: 8790, token: 'x'.repeat(48), sha256: 'ab'.repeat(32) });
    expect(iranRouteConfig({ ...env, WIDGET_BRIDGE_IRAN_RELAY_TOKEN: 'short' })).toBeNull();
    expect(iranRouteConfig({ ...env, WIDGET_BRIDGE_IRAN_RELAY_URL: 'http://185.213.167.216:8790' })).toBeNull();
    expect(iranRouteConfig({ ...env, WIDGET_BRIDGE_IRAN_RELAY_SHA256: 'nope' })).toBeNull();
  });

  it('tunnels a host through Iran only after a direct connection fails, then keeps it there', async () => {
    const reach = await site();
    const direct = vi.fn(async () => { throw new Error('direct_timeout'); });
    const tunnel = vi.fn(async () => reach());
    const onIranHost = vi.fn();
    const egress = await startBridgeEgress({ iran: route, direct, tunnel, resolve: dns as never, onIranHost });
    closers.push(() => egress.close());
    expect(await through(egress.url, 'blocked.example.ir:443')).toEqual({ status: 'HTTP/1.1 200 Connection Established', body: 'pong' });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(tunnel).toHaveBeenCalledWith(route, 'blocked.example.ir');
    expect(onIranHost).toHaveBeenCalledWith('blocked.example.ir');
    expect(egress.viaIran()).toEqual(['blocked.example.ir']);
    // The next connection to that host goes straight to Iran.
    expect((await through(egress.url, 'blocked.example.ir:443')).body).toBe('pong');
    expect(direct).toHaveBeenCalledTimes(1);
    expect(tunnel).toHaveBeenCalledTimes(2);
  });

  it('keeps a host that answers directly off the Iran route', async () => {
    const reach = await site();
    const tunnel = vi.fn();
    const egress = await startBridgeEgress({ iran: route, direct: async () => reach(), tunnel, resolve: dns as never });
    closers.push(() => egress.close());
    expect((await through(egress.url, 'open.example.com:443')).body).toBe('pong');
    expect(tunnel).not.toHaveBeenCalled();
    expect(egress.viaIran()).toEqual([]);
  });

  it('refuses when there is no Iran route, the relay fails too, or the destination is not allowed', async () => {
    const failing = async () => { throw new Error('direct_timeout'); };
    const none = await startBridgeEgress({ direct: failing, resolve: dns as never });
    closers.push(() => none.close());
    expect((await through(none.url, 'blocked.example.ir:443')).status).toBe('HTTP/1.1 403 Forbidden');
    const tunnel = vi.fn(async () => { throw new Error('iran_route_refused'); });
    const relay = await startBridgeEgress({ iran: route, direct: failing, tunnel, resolve: dns as never });
    closers.push(() => relay.close());
    expect((await through(relay.url, 'blocked.example.ir:443')).status).toBe('HTTP/1.1 403 Forbidden');
    expect(relay.viaIran()).toEqual([]);
    // The relay is never asked for a destination the worker itself refuses.
    expect((await through(relay.url, 'blocked.example.ir:5432')).status).toBe('HTTP/1.1 403 Forbidden');
    expect((await through(relay.url, 'localhost:443')).status).toBe('HTTP/1.1 403 Forbidden');
    expect(tunnel).toHaveBeenCalledTimes(1);
  });
});
