/**
 * The widgets in WebKitGTK, the only WebKit a Linux machine has: its own
 * WebDriver (`WebKitWebDriver`) drives its own small browser (`MiniBrowser`)
 * on a display of its own (Xvfb). It is NOT Safari: the same engine family,
 * without Apple's fonts, touch, on-screen keyboard or iOS's toolbars. What
 * passes here still has to be seen on a real iPhone and a real Mac.
 *
 * WebDriver cannot answer a request in a page's place as Playwright does, so
 * `RouteServer` gives each origin of a harness a port of its own and hands
 * what arrives to the harness's own route handler.
 *
 *   apt-get install webkit2gtk-driver xvfb
 */
import type { Page, Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const DRIVER = '/usr/bin/WebKitWebDriver';
const LIBS = ['/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu'];
const VERSIONS = ['webkit2gtk-4.1', 'webkit2gtk-4.0'];

const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

function miniBrowser(): string {
  const at = LIBS.flatMap((lib) => VERSIONS.map((version) => `${lib}/${version}/MiniBrowser`)).find((file) => existsSync(file));
  if (!at || !existsSync(DRIVER)) throw new Error('WebKitGTK is not installed: apt-get install webkit2gtk-driver xvfb');
  return at;
}

/** A display for the browser's windows, `:<n>` chosen by Xvfb itself. */
export async function startDisplay(): Promise<{ name: string; stop(): void }> {
  const proc = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1200x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  const name = await new Promise<string>((done, failed) => {
    let said = '';
    proc.stdio[3]!.on('data', (d: Buffer) => { said += d.toString(); if (said.includes('\n')) done(`:${said.trim()}`); });
    proc.once('error', failed);
    proc.once('exit', (code) => failed(new Error(`Xvfb ended (${code})`)));
  });
  return { name, stop: () => { proc.kill('SIGTERM'); } };
}

export class WebKit {
  /** What the browser says it is (`browserName`, `browserVersion`). */
  about = '';
  private session = '';
  private constructor(private readonly proc: ChildProcess, private readonly base: string) {}

  /** `more`: further capabilities of the session (`acceptInsecureCerts` for a site of this machine's own). */
  static async start(display: string, size: readonly [number, number], more: Record<string, unknown> = {}): Promise<WebKit> {
    const binary = miniBrowser();
    const free = createServer();
    await new Promise<void>((ready) => { free.listen(0, '127.0.0.1', ready); });
    const { port } = free.address() as AddressInfo;
    await new Promise<void>((closed) => { free.close(() => closed()); });
    // (The pages are this machine's own: no proxy between them and the browser.)
    const env = { ...process.env, DISPLAY: display, GDK_BACKEND: 'x11', NO_AT_BRIDGE: '1', no_proxy: '127.0.0.1,localhost', NO_PROXY: '127.0.0.1,localhost' };
    const w = new WebKit(spawn(DRIVER, [`--port=${port}`], { env, stdio: 'ignore' }), `http://127.0.0.1:${port}`);
    try {
      for (let i = 0; i < 100 && !(await fetch(`${w.base}/status`).then((r) => r.ok, () => false)); i++) await sleep(100);
      const made = await w.ask('POST', '/session', { capabilities: { alwaysMatch: { ...more, 'webkitgtk:browserOptions': { binary, args: ['--automation'] } } } }) as { sessionId: string; capabilities: Record<string, unknown> };
      w.session = made.sessionId;
      w.about = `${String(made.capabilities.browserName)} ${String(made.capabilities.browserVersion)}`;
      await w.command('POST', '/window/rect', { x: 0, y: 0, width: size[0], height: size[1] });
      return w;
    } catch (err) { await w.stop(); throw err; }
  }

  private async ask(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(this.base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const { value } = await res.json() as { value: unknown };
    if (!res.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value).slice(0, 400)}`);
    return value;
  }
  private command(method: string, path: string, body?: unknown) { return this.ask(method, `/session/${this.session}${path}`, body); }

  goto(url: string) { return this.command('POST', '/url', { url }); }
  /** As Playwright's `page.evaluate`: a function and its one argument. */
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R> {
    return this.command('POST', '/execute/sync', { script: `return (${fn.toString()}).apply(null, arguments)`, args: [arg ?? null] }) as Promise<R>;
  }
  async until<A>(what: string, fn: (arg: A) => unknown, arg?: A, ms = 10_000): Promise<void> {
    // `(0, …)` of a page still loading throws: asked again like a "not yet".
    for (const from = Date.now(); !(await this.evaluate(fn, arg).catch(() => false)); await sleep(60)) {
      if (Date.now() - from > ms) throw new Error(`waited ${ms} ms for ${what}`);
    }
  }
  /** A real press at the middle of the first one shown of `selector` in the host's shadow root, refused when something lies over it. */
  async press(host: string, selector: string): Promise<void> {
    const at = await this.evaluate(({ h, s }) => {
      const root = document.querySelector(h)!.shadowRoot!;
      const el = [...root.querySelectorAll(s)].find((e) => e.checkVisibility({ visibilityProperty: true }));
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const box = el.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = root.elementFromPoint(x, y);
      return { x, y, over: hit && (hit === el || el.contains(hit)) ? '' : hit ? hit.outerHTML.slice(0, 120) : 'nothing there' };
    }, { h: host, s: selector });
    if (!at) throw new Error(`nothing to press: ${selector}`);
    if (at.over) throw new Error(`${selector} is under ${at.over}`);
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 0, x: at.x, y: at.y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
    ] }] });
  }
  async type(text: string): Promise<void> {
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
  }
  /** The browser's windows. What follows is said to the one `use` names: to its page or, with `frame`, to that frame of it. */
  windows() { return this.command('GET', '/window/handles') as Promise<string[]>; }
  window() { return this.command('GET', '/window') as Promise<string>; }
  async use(window: string, frame?: number): Promise<void> {
    await this.command('POST', '/window', { handle: window });
    await this.command('POST', '/frame', { id: null });
    if (frame !== undefined) await this.command('POST', '/frame', { id: frame });
  }
  /** One more window, not yet the one in use. */
  async another(): Promise<string> { return (await this.command('POST', '/window/new', { type: 'window' }) as { handle: string }).handle; }
  async screenshot(file: string): Promise<void> { writeFileSync(file, Buffer.from(await this.command('GET', '/screenshot') as string, 'base64')); }
  async stop(): Promise<void> {
    if (this.session) await this.command('DELETE', '').catch(() => undefined);
    this.proc.kill('SIGTERM');
  }
}

type Handler = (route: Route) => Promise<unknown>;
type Answer = { status?: number; contentType?: string; headers?: Record<string, string>; body?: string | Buffer };

/** A harness's Playwright route handler, answering over HTTP: one port for each of its origins. */
export class RouteServer {
  handler: Handler | null = null;
  /** Scripts for the head of every page, before its own (`page.addInitScript`). */
  readonly init: string[] = [];
  private readonly servers: Server[] = [];
  /** Origin → the address that stands for it. */
  private readonly at = new Map<string, string>();

  async start(origins: readonly string[]): Promise<void> {
    for (const origin of origins) {
      const server = createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on('data', (part: Buffer) => parts.push(part));
        req.on('end', () => {
          const body = Buffer.concat(parts).toString();
          const url = origin + req.url!;
          const request = { method: () => req.method!, url: () => url, postData: () => body || null, headers: () => req.headers };
          const route = {
            request: () => request,
            fulfill: async (answer: Answer) => {
              const { type, headers, out } = this.translated(answer, req.headers.origin);
              res.writeHead(answer.status || 200, { ...headers, 'content-type': type }).end(out);
            },
            abort: async () => { res.destroy(); },
          };
          this.handler!(route as unknown as Route).catch((err: Error) => { if (!res.headersSent) res.writeHead(500); res.end(err.message); });
        });
      });
      await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
      this.servers.push(server);
      this.at.set(origin, `http://localhost:${(server.address() as AddressInfo).port}`);
    }
  }
  url(origin: string): string { return this.at.get(origin)!; }

  /** The answer with every origin's own address in it, and a page's scripts and error log at its head. */
  private translated(answer: Answer, from?: string) {
    const named = (text: string) => [...this.at].reduce((t, [origin, at]) => t.split(origin).join(at), text);
    const plain = answer.contentType || answer.headers?.['content-type'] || 'application/octet-stream';
    const text = /html|javascript|json|css/.test(plain);
    let out: string | Buffer = answer.body ?? '';
    if (text) out = named(out.toString());
    if (/html/.test(plain)) {
      const log = `window.__errors=[];addEventListener('error',function(e){__errors.push(String(e.message))});addEventListener('unhandledrejection',function(e){__errors.push('rejection: '+String(e.reason))})`;
      out = String(out).replace('<head>', () => `<head><script>${[log, ...this.init].join(';')}</script>`);
    }
    const headers = Object.fromEntries(Object.entries(answer.headers || {}).map(([key, value]) => [key.toLowerCase(), named(value)]));
    if (headers['access-control-allow-origin'] && headers['access-control-allow-origin'] !== '*') headers['access-control-allow-origin'] = from || '*';
    return { headers, out, type: text && !/charset/.test(plain) ? `${plain}; charset=utf-8` : plain };
  }
  stop(): void { for (const server of this.servers) { server.closeAllConnections(); server.close(); } }
}

/** What the harnesses use of a Playwright page (`evaluate`, `addInitScript`), on this browser. */
export function pageOf(browser: WebKit, server: RouteServer): Page {
  return {
    on() { /* the page's errors are read from its own log (`__errors`) */ },
    evaluate: (fn: (arg: unknown) => unknown, arg: unknown) => browser.evaluate(fn, arg),
    addInitScript: async (fn: (arg: unknown) => void, arg: unknown) => { server.init.push(`(${fn.toString()})(${JSON.stringify(arg)})`); },
  } as unknown as Page;
}
