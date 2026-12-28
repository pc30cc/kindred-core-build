/**
 * The site of harness/languageWidget.ts with the chat's own controls on
 * (docs/visitor-widget/P6.md §4): the menu, the separate window and the
 * printout, as a build ships them, their words in the language the page
 * speaks. One conversation is kept in memory for every page of the browser,
 * so what a visitor writes in one tab, or in the chat's own window, is what
 * the others are answered.
 *
 * It answers over TLS on this machine (TlsSite), not through Playwright's
 * routes: what a window asks for first, while the page that opened it is
 * still writing it, leaves before Playwright is there to answer. The hosts
 * are `*.localhost`, which every browser takes for this machine and each for
 * a site of its own, so the visitor's cookie is a third party's, as it is on
 * a customer's site.
 */
import { expect, type BrowserContext, type Frame, type Page, type Route } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readPack } from '../../scripts/build/widgetLocales.mjs';
import type { ChatExport } from '../../shared/widgetControls';
import { CONTROL_WORDS, type ControlWordKey } from '../../shared/widgetControlsWords';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../../src/lib/widgetEmbed';
import { API, buildWidgets, FILES, LanguageSite, SITE, WS, type LanguageBuild, type SiteOptions } from './languageWidget';

export { buildWidgets, WS, type LanguageBuild };
/** The visitor's conversation. */
export const CID = '33333333-3333-4333-8333-333333333333';
type Row = Record<string, unknown>;

type Handler = (route: Route) => Promise<unknown>;
interface Answer { status?: number; contentType?: string; headers?: Record<string, string>; body?: string | Buffer }

/** A key and a certificate for `*.localhost`, for this run only. */
function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(path.join(tmpdir(), 'widget-tls-'));
  try {
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,DNS:*.localhost', '-keyout', key, '-out', cert], { stdio: 'pipe' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The harness's origins on one local port, answered by its own route handlers (`route` as a BrowserContext's: the last one first, `fallback()` the one before). */
export class TlsSite {
  private readonly handlers: Array<[prefix: string, handler: Handler]> = [];
  private readonly at = new Map<string, string>();
  private constructor(private readonly server: Server) {}

  static async start(): Promise<TlsSite> {
    const site: TlsSite = new TlsSite(createServer(certificate(), (req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (part: Buffer) => parts.push(part));
      req.on('end', () => {
        const origin = [...site.at].find(([, at]) => at === `https://${req.headers.host}`)?.[0];
        const url = `${origin}${req.url}`;
        const body = Buffer.concat(parts).toString();
        const request = { method: () => req.method!, url: () => url, postData: () => body || null, headers: () => req.headers };
        const queue = site.handlers.filter(([prefix]) => url.startsWith(prefix)).reverse();
        const next = async (): Promise<unknown> => {
          const [, handler] = queue.shift()!;
          return handler({
            request: () => request,
            fallback: next,
            fulfill: async (answer: Answer) => {
              const type = answer.contentType || 'application/octet-stream';
              const text = /html|javascript|json|css/.test(type);
              res.writeHead(answer.status || 200, { ...Object.fromEntries(Object.entries(answer.headers || {}).map(([k, v]) => [k, site.named(v)])), 'content-type': text ? `${type}; charset=utf-8` : type });
              res.end(text ? site.named(String(answer.body ?? '')) : answer.body);
            },
            abort: async () => { res.destroy(); },
          } as unknown as Route);
        };
        next().catch((err: Error) => { if (!res.headersSent) res.writeHead(500); res.end(err.message); });
      });
    }));
    await new Promise<void>((ready) => { site.server.listen(0, '127.0.0.1', ready); });
    const { port } = site.server.address() as AddressInfo;
    for (const [origin, name] of [[SITE, 'shop'], [FILES, 'files'], [API, 'api']]) site.at.set(origin, `https://${name}.localhost:${port}`);
    return site;
  }
  async route(pattern: string, handler: Handler): Promise<void> { this.handlers.push([pattern.replace(/\*+(\/\*)?$/, ''), handler]); }
  /** Where an origin of the harness is. */
  url(origin: string): string { return this.at.get(origin)!; }
  private named(text: string): string { return [...this.at].reduce((t, [origin, at]) => t.split(origin).join(at), text); }
  stop(): void { this.server.closeAllConnections(); this.server.close(); }
}

export interface ControlsOptions extends Omit<SiteOptions, 'conversations' | 'threads'> {
  /** What of `config.controls` is on; the default nothing, and then no `controls` at all. */
  controls?: { menu?: boolean; window?: boolean; end?: boolean; export?: boolean };
  /** What the visitor's conversation holds; left out: there is none yet. */
  thread?: Row[];
  /** What GET …/export answers: the rows, or a status. */
  exported?: ChatExport | number;
  /** The page's own response headers: its Content-Security-Policy, its opener policy. */
  headers?: Record<string, string>;
  /** The nonce the snippet's tag carries. */
  nonce?: string;
  /** More of the page's own markup, before the snippet. */
  head?: string;
  /** The browser keeps no cookie of the server's (Safari): the visitor is told by the credential the loader keeps. */
  cookieless?: boolean;
}

/** A customer's page with as strict a policy as a chat widget can stand on: its own nonce, no frame, no base, an opener policy. */
export const STRICT: Partial<ControlsOptions> = {
  nonce: 'R4nd0mN0nce',
  headers: {
    'content-security-policy': [
      "default-src 'none'", "script-src 'nonce-R4nd0mN0nce' 'strict-dynamic'", `style-src 'unsafe-inline' ${FILES}`, `font-src ${FILES}`, 'img-src data: blob:', `connect-src ${API} ${FILES}`,
      "base-uri 'none'", "frame-src 'none'", "child-src 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'",
    ].join('; '),
    'cross-origin-opener-policy': 'same-origin', 'x-frame-options': 'DENY',
  },
};

/** The controls' words in a language: ours, or its pack's. */
export function controlWords(id: string): Record<ControlWordKey, string> {
  return CONTROL_WORDS[id as keyof typeof CONTROL_WORDS] ?? (readPack(id) as unknown as { controls: Record<ControlWordKey, string> }).controls;
}
export const said = (id: string, who: 'visitor' | 'agent', text: string, minutesAgo = 0): Row => ({
  id, role: who, sender_type: who === 'agent' ? 'agent' : 'contact', ...(who === 'agent' ? { sender_name: 'Sara' } : {}), text, conversation_id: CID,
  time: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});

/** Every request to the API, and which visitor made it: by the server's own cookie (`dvsid`), else by the credential it gave. */
export interface Asked { method: string; path: string; visitor: string | null }

export class ControlsSite extends LanguageSite {
  declare readonly options: ControlsOptions;
  readonly asked: Asked[] = [];
  /** The conversation as the server has it; null before the first message. */
  thread: Row[] | null;
  /** The visitor it belongs to: the first one who came. */
  owner: string | null = null;
  /** A path (part) → its answer waits for this. */
  readonly slow = new Map<string, Promise<unknown>>();
  /** A path of the customer's site → its own document, without the widget. */
  readonly pages = new Map<string, string>();

  constructor(page: Page, build: LanguageBuild, readonly server: TlsSite, options: ControlsOptions) {
    super(page, build, options);
    this.thread = options.thread ?? null;
  }
  /** The customer's page. */
  get home(): string { return `${this.server.url(SITE)}/`; }
  /** The requests to a path of the API since `from`. */
  count(part: string, from = 0): number { return this.asked.slice(from).filter((a) => a.path.includes(part)).length; }

  override config(pick?: unknown): Record<string, unknown> {
    const config = super.config(pick);
    const { controls } = this.options;
    if (!controls) return config;
    return {
      ...config,
      controls: {
        menu: false, window: false, end: false, export: false, ...controls, words: controlWords(String(config.locale)), styleUrl: this.url('runtime-menu.css'),
        ...(controls.export ? { printStyleUrl: this.url('runtime-print.css') } : {}),
      },
      modules: {
        ...(config.modules as Row), menu: this.url('runtime-menu.js'), ...this.parts({ controls: true }),
        ...(controls.window ? { window: this.url('runtime-window.js') } : {}), ...(controls.export ? { print: this.url('runtime-print.js') } : {}),
      },
      ...this.options.config,
    };
  }

  /** The team writes: in the conversation, and in each of `pages` as soon as it asks. */
  async says(id: string, text: string, ...pages: Page[]): Promise<void> {
    this.thread!.push(said(id, 'agent', text));
    await Promise.all(pages.map((page) => this.ask(page)));
  }
  /** `page` asks for what is new now, as it does by itself every few seconds. */
  async ask(page: Page): Promise<void> {
    await page.evaluate(() => { for (const w of [window, ...Array.from(window.frames)]) w.document.dispatchEvent(new Event('visibilitychange')); });
  }

  override async visit(page: Page = this.page): Promise<void> {
    await page.goto(this.home);
    await page.locator('gs-widget .launcher:not(.pending)').waitFor();
  }

  /** Its answers, from this machine's own server. */
  async serve(): Promise<void> {
    await super.route(this.server as unknown as BrowserContext);
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const { headers, nonce, head = '' } = this.options;
    const snippet = buildWidgetEmbedSnippet(urls, { variant: 'script', workspaceId: WS }).replace('<script', nonce ? `<script nonce="${nonce}"` : '<script');
    await this.server.route(`${SITE}/**`, (r) => r.fulfill({
      status: 200, contentType: 'text/html', headers,
      body: this.pages.get(new URL(r.request().url()).pathname) ?? `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shoes &amp; bags</title><link rel="icon" href="data:,">${head}${snippet}</head>` +
        '<body><main><h1>Nilufar</h1></main></body></html>',
    }));
    await this.server.route(`${API}/**`, (r) => this.answer(r));
  }

  private async answer(r: Route): Promise<unknown> {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    const cors = { 'access-control-allow-origin': req.headers().origin ?? '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type, x-widget-token, x-widget-visitor, authorization', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const sent = ((): Row => { try { return JSON.parse(req.postData() || '{}') as Row; } catch { return {}; } })();
    const cookie = /(?:^|;\s*)dvsid=([^;]+)/.exec(req.headers().cookie ?? '')?.[1] ?? null;
    const known = cookie ?? /^vc\.(.+)$/.exec(String(req.headers()['x-widget-visitor'] ?? sent.visitor_credential))?.[1] ?? null;
    this.asked.push({ method: req.method(), path: p, visitor: known });
    for (const [part, until] of this.slow) if (req.url().includes(part)) await until;
    if ([...this.failing.keys()].some((part) => req.url().includes(part))) return r.fallback();
    const json = (body: unknown, status = 200, more: Record<string, string> = {}) => r.fulfill({ status, contentType: 'application/json', headers: { ...cors, ...more }, body: JSON.stringify(body) });
    if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
      this.boots.push(sent);
      const visitor = known ?? randomUUID();
      this.owner ??= visitor;
      const config = this.config(sent.ui_language);
      return json(
        { session_token: 't', workspace_id: WS, protocol: 3, availability: config.availability, visitor_credential: cookie ? '' : `vc.${visitor}`, visitor_cookie: !!cookie, config }, 200,
        cookie || this.options.cookieless ? {} : { 'set-cookie': `dvsid=${visitor}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=86400` },
      );
    }
    // Another visitor has no such conversation.
    const rows = known === this.owner ? this.thread : null;
    if (p.endsWith('/export')) {
      const { exported = 404 } = this.options;
      return typeof exported === 'number' ? json({ error: 'x' }, exported) : json(exported);
    }
    if (p === '/api/widget/message' && req.method() === 'POST') {
      this.messages.push(sent);
      this.thread ??= [];
      this.thread.push(said(`v${this.messages.length}`, 'visitor', String(sent.message)));
      return json({ ok: true, conversation_id: CID, message_id: `v${this.messages.length}` });
    }
    if (p === '/api/widget/poll') return json(rows ? { conversation_id: CID, status: 'open', messages: rows.slice(-20) } : { conversation_id: null, messages: [] });
    if (p === '/api/widget/history') return json({ messages: rows ?? [], assigned_operator: null });
    if (p.endsWith('/identity/history')) return json({ conversation_id: rows ? CID : null, messages: rows ?? [] });
    if (p === '/api/widget/conversations') {
      const last = rows?.at(-1);
      return json({ conversations: last ? [{ id: CID, status: 'open', preview: last.text, unreadCount: 0, hasVisitorMessage: true, operatorName: 'Sara', updatedAt: last.time, lastMessageAt: last.time }] : [] });
    }
    return r.fallback();
  }
}

/** What `page` or the chat's own window shows of the chat. */
export type Shown = Page | Frame;
export const inChat = (at: Shown, selector: string) => at.locator(`gs-widget ${selector}`);
/** The launcher pressed, and the current conversation on screen. */
export async function openChat(at: Shown): Promise<void> {
  await inChat(at, '.launcher').press('Enter');
  await inChat(at, '.panel.visible').waitFor();
  await at.evaluate(`window.__gs_runtime._instance.setTab('chat')`);
  await expect(inChat(at, '[data-msg-input]')).toBeVisible();
}
/** The chat's own window, opened from `page`, and the frame the chat stands in once it does; the page's panel has gone by then. */
export async function popOut(page: Page): Promise<{ win: Page; chat: Frame }> {
  const popup = page.waitForEvent('popup');
  await choose(page, 'window');
  const win = await popup;
  const chat = await chatOf(win);
  await expect(inChat(page, '.panel.visible')).toHaveCount(0);
  return { win, chat };
}
type Mark = { state: string } | undefined;
/** The frame of the chat that stands in the window `win`. */
export async function chatOf(win: Page): Promise<Frame> {
  await expect.poll(() => win.evaluate(() => (Array.from(window.frames).map((f) => (f as unknown as { __gs_window: Mark }).__gs_window?.state)).join())).toBe('ready');
  return win.frames().at(-1)!;
}
/** An item of the chat's ⋯ menu. */
export const itemOf = (at: Shown, id: string) => inChat(at, `[data-chat-menu-action="${id}"]`);
export async function openMenu(at: Shown): Promise<void> {
  await inChat(at, '[data-chat-menu-toggle]').click();
  await inChat(at, '[data-chat-menu]').waitFor();
}
export async function choose(at: Shown, id: string): Promise<void> {
  await openMenu(at);
  await itemOf(at, id).click();
}
