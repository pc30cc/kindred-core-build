/** Widget → Tickets over a server that keeps the contract of docs/visitor-widget/P5.md §4 (the shared rule decides which form is valid). */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { PREVIEW_SOURCE, previewDocument, type PreviewLook } from '@/features/widgetForms/previewDocument';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { cleanTicketForm } from '../../../shared/visitorTickets';
import { TicketsPage } from './TicketsPage';

export const WS = '55555555-5555-4555-8555-555555555555';

export interface FakeServer {
  planned: boolean;
  /** The AI assistant is in the plan. */
  ai: boolean;
  /** Whether migration 452 is there. */
  migrated: boolean;
  settings: Record<string, unknown>;
  departments: { id: string; name: string }[];
  /** The languages the widget speaks. */
  languages: string[];
  closing: { inactivity_close_enabled: boolean; inactivity_close_default_hours: number };
  requests: { method: string; url: string; body: Record<string, unknown> | null }[];
}
export const server = {} as FakeServer;
/** What was saved, in order. */
export const saved = () => server.requests.filter((r) => r.method === 'PATCH').map((r) => r.body);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function save(patch: Record<string, unknown>): Response {
  if (!server.migrated) return json({ error: 'tickets_migration_required' }, 409);
  const next = { ...patch };
  if ('ticket_form' in next) {
    const form = cleanTicketForm(next.ticket_form);
    if (form.ok === false) return json({ error: 'Invalid input', issues: [{ path: ['ticket_form', form.at].filter(Boolean).join('.'), message: form.problem }] }, 400);
    next.ticket_form = form.value;
  }
  // What is stored, "off" and the default form need no plan.
  const asks = Object.entries(next).some(([key, value]) => !same(value, server.settings[key]) && value !== 'off' && !same(value, {}));
  if (!server.planned && asks) return json({ error: 'plan_upgrade_required', denied: ['widget_tickets'] }, 403);
  server.settings = { ...server.settings, ...next };
  return json({ settings: server.settings });
}

function serve(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  server.requests.push({ method, url, body });
  if (url.endsWith(`/api/widget-settings/${WS}`)) return method === 'PATCH' ? save(body ?? {}) : json({ settings: server.settings, visitor_languages: null });
  if (url.includes('/effective')) {
    return json({ modules: { ai_assistant: { value: server.ai } }, channels: {}, limits: {}, features: { widget_attachments: { value: true }, widget_appearance: { value: true }, widget_tickets: { value: server.planned } } });
  }
  if (url.includes('/routing-policy')) return json({ policy: server.closing });
  if (url.includes(`/api/widget-settings/${WS}/templates`)) return json({ templates: [], booking: { departments: server.departments } });
  if (url.endsWith(`/api/content-translations/${WS}`)) {
    return json({ ready: true, allowed: true, ai: false, languages: server.languages, source_language: 'en', kinds: [{ id: 'widget_ticket_form', group: 'tickets', can_publish: true, total: 1, counts: {} }] });
  }
  return json({}, 404);
}

export function fakeServer() {
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.scrollIntoView ??= () => undefined;
    Element.prototype.hasPointerCapture ??= () => false;
    clearEffectiveEntitlementsCache();
    Object.assign(server, {
      planned: true, ai: true, migrated: true, requests: [],
      settings: { workspace_id: WS, chat_enabled: true, offline_mode: 'capture_message', attachments_enabled: true, inactivity_close_hours: null, ticket_mode: 'off', ticket_form: {} },
      departments: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Support' }],
      languages: ['en', 'de'],
      closing: { inactivity_close_enabled: true, inactivity_close_default_hours: 24 },
    } satisfies FakeServer);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(String(url), init)));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
}

export async function open({ locale = 'en', language = locale }: { locale?: Locale; language?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <MemoryRouter><TicketsPage workspaceId={WS} planned={server.planned} language={language} /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.container.querySelector('[data-tickets-section], [data-tickets-updating]')).not.toBeNull());
  // The departments, the plan and the closing are read after the settings.
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return view;
}

/** What the section tells its preview's frame, once that says it can draw. */
export async function toldToFrame(): Promise<Record<string, unknown>> {
  const { contentWindow } = document.querySelector<HTMLIFrameElement>('[data-module-preview] iframe')!;
  const post = vi.spyOn(contentWindow!, 'postMessage').mockImplementation(() => undefined);
  await act(async () => { window.dispatchEvent(new MessageEvent('message', { source: contentWindow, data: { source: PREVIEW_SOURCE, state: 'ready', height: 10 } })); });
  await waitFor(() => expect(post).toHaveBeenCalled());
  return (post.mock.lastCall![0] as { draw: Record<string, unknown> }).draw;
}

/** A frame of the panel's as a browser would run it, with the widget's shipped files; `heard`: what it says to its page. */
export function runFrame(html: string, heard: (data: Record<string, unknown>) => void = () => undefined): JSDOM {
  class Files extends ResourceLoader {
    fetch(url: string) {
      const file = resolve(process.cwd(), `public${new URL(url).pathname}`);
      asked.push(new URL(url).pathname);
      return (existsSync(file) ? Promise.resolve(readFileSync(file)) : Promise.reject(new Error('404'))) as ReturnType<ResourceLoader['fetch']>;
    }
  }
  const dom = new JSDOM(html, {
    url: 'https://panel.example/', runScripts: 'dangerously', resources: new Files(), virtualConsole: new VirtualConsole(),
    beforeParse: (window) => {
      Object.assign(window, { fetch: async () => { throw new Error('no manifest here'); } });
      window.addEventListener('message', (e: MessageEvent) => heard(e.data as Record<string, unknown>));
    },
  });
  frames.push(dom);
  return dom;
}
/** The files the frames of a test asked for. */
export const asked: string[] = [];
const frames: JSDOM[] = [];
afterEach(() => { asked.length = 0; for (const one of frames.splice(0)) one.window.close(); });

/** The form's own frame, with `draw` drawn in it. */
export async function drawnByWidget(look: Partial<PreviewLook>, draw: unknown): Promise<HTMLElement> {
  const said: unknown[] = [];
  const dom = runFrame(previewDocument({ templateId: 'default', accent: '#0B7D6C', locale: 'en', intl: 'en-US', dir: 'ltr', ...look }), ({ state }) => { if (state) said.push(state); });
  await vi.waitFor(() => expect(said).toContain('ready'), 5000);
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window as unknown as Window, data: { source: PREVIEW_SOURCE, draw } }));
  await vi.waitFor(() => expect(said).toContain('drawn'));
  return dom.window.document.querySelector<HTMLElement>('#host')!;
}
