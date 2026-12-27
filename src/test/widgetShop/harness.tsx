/** The panel of shopping in the chat over a server that keeps the contract of docs/visitor-widget/P4.md §4.5 (the shared rules decide what is valid). */
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { UnsavedChangesGate } from '@/features/unsaved/UnsavedChangesGate';
import type { StoreConnection } from '@/features/plugins/stores/api';
import type { CouponStore } from '@/features/widgetShop/api';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { cleanCouponInput, couponState, type CouponInput, type WorkspaceCoupon } from '../../../shared/widgetShop';

export const WS = '55555555-5555-4555-8555-555555555555';
export const C1 = '11111111-1111-4111-8111-111111111111';
export const SHOP = 'https://shop.example';

export interface FakeServer {
  planned: Record<'widget_product_cards' | 'widget_cart' | 'widget_coupons', boolean>;
  coupons: WorkspaceCoupon[];
  stores: CouponStore[];
  connections: StoreConnection[];
  refuse: { match: RegExp; status: number; body: unknown } | null;
  requests: { method: string; url: string; body: Record<string, unknown> | null }[];
}
export const server = {} as FakeServer;
export const sent = (method: string, part: string) => server.requests.filter((r) => r.method === method && r.url.includes(part));

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function couponsRoute(method: string, id: string, body: Record<string, unknown>): Response {
  if (id === 'sendable') {
    return json({ coupons: server.coupons.filter((c) => couponState(c, Date.now()) === 'on').map(({ id: own, title, code, ends_at }) => ({ id: own, title, code, ends_at })) });
  }
  if (method === 'GET') return json({ coupons: server.coupons, allowed: server.planned.widget_coupons, stores: server.stores });
  const now = server.coupons.find((c) => c.id === id);
  if (id && !now) return json({ error: 'coupon_not_found' }, 404);
  if (method === 'DELETE') { server.coupons = server.coupons.filter((c) => c !== now); return json(null, 204); }
  if (now && body.version !== now.version) return json({ error: 'version_conflict', coupon: now }, 409);
  const cleaned = cleanCouponInput({ ...now, ...body } as CouponInput);
  if (cleaned.ok === false) return json({ error: 'invalid_coupon', field: cleaned.field, problem: cleaned.problem }, 400);
  if (!server.planned.widget_coupons && cleaned.value.enabled && !now?.enabled) return json({ error: 'plan_upgrade_required', denied: ['widget_coupons'] }, 403);
  const saved: WorkspaceCoupon = { ...cleaned.value, id: now?.id ?? crypto.randomUUID(), version: (now?.version ?? 0) + 1 };
  server.coupons = now ? server.coupons.map((c) => (c === now ? saved : c)) : [saved, ...server.coupons];
  return json({ coupon: saved }, now ? 200 : 201);
}

function serve(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  server.requests.push({ method, url, body });
  if (server.refuse?.match.test(`${method} ${url}`)) {
    const { status, body: answer } = server.refuse;
    server.refuse = null;
    return json(answer, status);
  }
  const coupons = url.match(/\/api\/widget-coupons\/[^/?]+\/?([^?]*)/);
  if (coupons) return couponsRoute(method, coupons[1], body ?? {});
  if (url.includes('/commerce/connections')) return json({ entitled: true, features: {}, connections: server.connections });
  if (url.includes('/effective')) {
    return json({ modules: { ai_assistant: { value: true }, commerce: { value: true } }, channels: {}, limits: {}, features: Object.fromEntries(Object.entries(server.planned).map(([key, value]) => [key, { value }])) });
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
      planned: { widget_product_cards: true, widget_cart: true, widget_coupons: true },
      coupons: [], stores: [{ origin: SHOP, name: 'My shop' }], connections: [], refuse: null, requests: [],
    } satisfies FakeServer);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(String(url), init)));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
}

export function show(ui: ReactNode, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } } });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <MemoryRouter><UnsavedChangesGate>{node}</UnsavedChangesGate></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(wrap(ui));
  return { ...view, again: (next: ReactNode) => view.rerender(wrap(next)) };
}

export const aCoupon = (patch: Partial<WorkspaceCoupon> = {}): WorkspaceCoupon => ({
  id: C1, code: 'WELCOME-10', title: 'Ten percent off', terms: 'First order only', success: '', store_origin: null, starts_at: null, ends_at: null, enabled: true, version: 3, ...patch,
});

export const aStore = (patch: Partial<StoreConnection> = {}): StoreConnection => ({
  id: 'store-1', provider_type: 'woocommerce', store_id: SHOP, store_name: 'My shop', plugin_edition: 'current', connector_version: '1.3.0', platform_version: '9.0.0',
  permissions: { products: true, prices: true, stock: true }, capabilities: ['cart.v1'], health: 'connected', catalog_ready: true, last_success_at: '2026-12-20T10:00:00Z',
  last_error_code: null, paused: false, problem: null, latest_version: '1.3.0', outdated: false, product_count: 4, sync: null, ...patch,
});
