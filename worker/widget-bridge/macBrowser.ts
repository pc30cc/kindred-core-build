import net from 'node:net';
import { chromium, type Browser } from '@playwright/test';
import { openIranTunnel, type RelayRoute } from './egress.js';

/**
 * The Mac route (owner, 2026-12-23): the browser itself runs on the owner's
 * Mac (`deploy/bridge-mac-route/browser.mjs`) and this worker drives it
 * through the hub. Sites open and messages leave from the Mac's connection;
 * before, the server's browser borrowed the Mac's connection for Goftino, and
 * every byte of Goftino's chat script went Goftino → Mac → server (11 s,
 * inachand.com), so the launcher showed but the chat never opened in time.
 */
export const MAC_BROWSER_HOST = 'browser.webyar.internal';
/**
 * What the Mac must reach before it takes a site: when it cannot, no site is
 * at fault and the campaign waits. WebYar's route exists for Goftino. RESPOK
 * has nothing to do with Goftino and no single provider (owner, 2026-12-28), so
 * its own site says whether the Mac is online.
 */
export const macReachHost = (appId: string) => appId === 'respok' ? 'respok.app' : 'www.goftino.com';

/** A tunnel to the Mac's browser and the path its control server answers on. */
export async function openMacBrowserTunnel(mac: RelayRoute, timeoutMs = 15_000): Promise<{ socket: net.Socket; path: string }> {
  const socket = await openIranTunnel(mac, MAC_BROWSER_HOST, timeoutMs);
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const end = (err?: Error, path?: string) => {
      clearTimeout(timer);
      socket.off('data', onData); socket.off('close', onClose); socket.off('error', onClose);
      if (err) { socket.on('error', () => {}); socket.destroy(); reject(err); } else resolve({ socket, path: path! });
    };
    const onClose = () => end(new Error('mac_browser_closed'));
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const at = buffer.indexOf('\n');
      if (at < 0) { if (buffer.length > 512) end(new Error('mac_browser_refused')); return; }
      const path = /^WS (\/[a-f0-9]{16,128})$/.exec(buffer.subarray(0, at).toString('latin1'))?.[1];
      if (!path) return end(new Error('mac_browser_refused'));
      socket.pause();
      const rest = buffer.subarray(at + 1);
      end(undefined, path);
      if (rest.length) socket.unshift(rest);
    };
    const timer = setTimeout(() => end(new Error('mac_browser_timeout')), timeoutMs);
    socket.on('data', onData); socket.once('close', onClose); socket.once('error', onClose);
    // The tunnel's own reader was taken off, which leaves the socket paused.
    socket.resume();
  });
}

/** Whether the Mac opens `host` (macReachHost) now. */
export async function macReaches(mac: RelayRoute, host: string, tunnel: typeof openIranTunnel = openIranTunnel): Promise<boolean> {
  try { const socket = await tunnel(mac, host, 12_000); socket.on('error', () => {}); socket.destroy(); return true; }
  catch { return false; }
}

/** The Mac can take a site: its browser answers and it reaches `host`. */
export async function macReady(mac: RelayRoute, host: string): Promise<boolean> {
  try { const { socket } = await openMacBrowserTunnel(mac, 12_000); socket.on('error', () => {}); socket.destroy(); }
  catch { return false; }
  return macReaches(mac, host);
}

export interface MacBrowser { browser: Browser; close: () => void }

/**
 * One connection for one site. Closing it, or losing the Mac, closes every
 * page it opened. The control connection arrives on a loopback listener that
 * takes a single client.
 */
export async function connectMacBrowser(mac: RelayRoute): Promise<MacBrowser> {
  const { socket, path } = await openMacBrowserTunnel(mac);
  socket.on('error', () => {});
  const close = () => { server.close(); socket.destroy(); };
  const server = net.createServer(client => {
    server.close();
    client.on('error', () => socket.destroy());
    client.on('close', () => socket.destroy());
    socket.on('close', () => client.destroy());
    client.pipe(socket); socket.pipe(client);
  });
  server.maxConnections = 1;
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as net.AddressInfo;
    const browser = await chromium.connect(`ws://127.0.0.1:${port}${path}`, { timeout: 30_000 });
    return { browser, close };
  } catch (err) { close(); throw err; }
}

/**
 * A stalled line does not close by itself, and a Playwright call waiting on it
 * would wait for ever. Asks the browser something small every few seconds and
 * calls `onLost` when it does not answer.
 */
export function watchMac(ask: () => Promise<unknown>, onLost: () => void, everyMs = 8000, answerMs = 25_000): () => void {
  let waiting = false;
  const timer = setInterval(() => {
    if (waiting) return;
    waiting = true;
    const late = setTimeout(onLost, answerMs);
    ask().catch(() => {}).finally(() => { clearTimeout(late); waiting = false; });
  }, everyMs);
  return () => clearInterval(timer);
}
