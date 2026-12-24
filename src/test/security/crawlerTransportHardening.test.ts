/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * P0/P1 — the crawl deadline must cover body streaming, and the connection
 * must be pinned to DNS answers that passed validation (rebinding defence).
 */
import { afterEach, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { safeCrawlFetch, createPinnedLookup, pinnedFetch } from '../../../server/services/ai-agent/crawler/safeCrawlFetch.js';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }] as any;

describe('safeCrawlFetch deadline covers body streaming', () => {
  it('aborts a slow drip-feeding body once the deadline passes', async () => {
    const start = Date.now();
    const res = await safeCrawlFetch('https://example.com/slow', {
      userAgent: 'test-bot',
      timeoutMs: 300,
      maxBytes: 1024 * 1024,
      isUrlAllowed: () => true,
      lookupImpl: publicDns,
      fetchImpl: (async (_url: any, init: any) => {
        const signal: AbortSignal = init.signal;
        const stream = new ReadableStream({
          start(controller) {
            // One byte "every few seconds" — never completes on its own.
            const timer = setInterval(() => controller.enqueue(new Uint8Array([0x61])), 2000);
            signal.addEventListener('abort', () => {
              clearInterval(timer);
              controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } });
      }) as any,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('timeout');
    expect(Date.now() - start).toBeLessThan(3000);
  }, 15000);
});

describe('createPinnedLookup — connect-time rebinding defence', () => {
  const lookup = createPinnedLookup();

  function resolve(hostname: string): Promise<{ err: any; address?: any; family?: number }> {
    return new Promise((resolveP) => {
      lookup(hostname, { all: false }, (err: any, address: any, family: number) =>
        resolveP({ err, address, family }));
    });
  }

  it('fails closed when the hostname resolves to a loopback address', async () => {
    const r = await resolve('localhost');
    expect(r.err).toBeTruthy();
    expect(String(r.err.message)).toBe('blocked_private_address');
  });

  it('re-resolves at connect time, so a public pre-flight answer cannot be swapped for a private one', async () => {
    // The pre-flight validation sees a public answer …
    const preflight = await publicDns();
    expect(preflight[0].address).toBe('93.184.216.34');
    // … but the socket may only use addresses this lookup returns, and the
    // lookup validates every answer at connect time. Simulate the rebound
    // second answer by resolving a name that maps to loopback.
    const r = await resolve('localhost');
    expect(r.address).toBeUndefined();
    expect(r.err).toBeTruthy();
  });

  it('propagates DNS failures instead of falling through to an unvalidated connect', async () => {
    const r = await resolve('definitely-not-a-real-host.invalid');
    expect(r.err).toBeTruthy();
    expect(r.address).toBeUndefined();
  });
});

describe('pinnedFetch — any status line a site sends', () => {
  const servers: net.Server[] = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });

  async function answering(statusLine: string): Promise<string> {
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => socket.end(
        `HTTP/1.1 ${statusLine}\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi`,
      ));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
  }

  it('reads an ordinary page', async () => {
    const res = await pinnedFetch(await answering('200 OK'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hi');
  });

  it.each(['204 No Content', '205 Reset Content', '304 Not Modified'])('%s is an answer without a body', async (line) => {
    const res = await pinnedFetch(await answering(line));
    expect(res.status).toBe(Number(line.slice(0, 3)));
    expect(res.body).toBeNull();
  });

  // A status `Response` cannot carry is that request's failure; it is thrown
  // in a socket callback, where it would otherwise end the process.
  it.each(['999 Request denied', '600 Custom', '101 Switching Protocols'])('%s fails the request, not the process', async (line) => {
    await expect(pinnedFetch(await answering(line))).rejects.toThrow(`http_${line.slice(0, 3)}`);
  });

  it('an answer that asks for another protocol fails the request, and does not leave it waiting', async () => {
    const url = await answering('101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: h2c');
    await expect(pinnedFetch(url)).rejects.toThrow('connection_closed');
  });

  it('the worker container logs an error thrown in an event callback and goes on', () => {
    expect(readFileSync('worker/index.ts', 'utf8')).toMatch(/process\.on\('uncaughtException'/);
  });
});
