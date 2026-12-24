/**
 * The visitor map tooltip is an HTML string Leaflet assigns via innerHTML.
 * Page URL, city/country and country code all come from the visitor, so a
 * crafted value must render as text, never as markup.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('leaflet.markercluster', () => ({}));
vi.mock('leaflet/dist/leaflet.css', () => ({}));
vi.mock('leaflet.markercluster/dist/MarkerCluster.css', () => ({}));
vi.mock('leaflet.markercluster/dist/MarkerCluster.Default.css', () => ({}));

import { buildTooltipHtml } from '@/components/visitors/visitorMapTooltip';
import type { MapMarker } from '@/lib/visitors-api';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

/** The panel's translator over one locale file (a missing key shows as itself). */
const translator = (dict: unknown) => (key: string) =>
  String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict) ?? key);
const t = translator(en);

const XSS = '<img src=x onerror="alert(1)">';

function marker(over: Partial<MapMarker>): MapMarker {
  return {
    id: 'v1',
    lat: 35.7,
    lng: 51.4,
    status: 'online',
    city: 'Tehran',
    country: 'Iran',
    country_code: 'IR',
    current_page: 'https://shop.example/products',
    last_activity_at: new Date().toISOString(),
    source: 'ip',
    ...over,
  } as MapMarker;
}

function render(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

describe('VisitorMap tooltip', () => {
  it('renders a normal marker unchanged', () => {
    const root = render(buildTooltipHtml(marker({}), 'en', t));
    expect(root.querySelector('.vm-status-label')?.textContent).toBe('Online');
    expect(root.querySelector('.vm-flag')?.textContent).toBe('IR');
    expect(root.querySelector('.vm-page')?.textContent).toBe('shop.example/products');
    // Bidi isolation marks survive escaping.
    expect(root.querySelector('.vm-loc-text')?.textContent).toMatch(/^⁨.*⁩$/);
  });

  it('escapes visitor-controlled city, country, code and page', () => {
    const html = buildTooltipHtml(
      marker({
        city: XSS,
        country: XSS,
        country_code: `"><svg onload=alert(1)>` as unknown as string,
        current_page: `javascript:${XSS}`,
      }),
      'en',
      t,
    );
    const root = render(html);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('svg')).toBeNull();
    expect(root.querySelector('[onerror],[onload]')).toBeNull();
    expect(root.querySelector('.vm-loc-text')?.textContent).toContain(XSS);
  });

  it('takes status colour/label from the constant map only', () => {
    for (const status of ['constructor', '__proto__', 'x" onmouseover="alert(1)']) {
      const root = render(buildTooltipHtml(marker({ status: status as MapMarker['status'] }), 'en', t));
      expect(root.querySelector('.vm-status-label')?.textContent).toBe('Unknown');
      expect(root.querySelector('[onmouseover]')).toBeNull();
      expect(root.querySelector('.vm-status-dot')?.getAttribute('style')).toBe('background:hsl(215, 20%, 55%)');
    }
  });

  it('speaks the panel\'s language: status, time, unknown place, approximate place', () => {
    const at = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    const text = (locale: string, dict: unknown, over: Partial<MapMarker>) =>
      (render(buildTooltipHtml(marker(over), locale, translator(dict))).textContent ?? '').replace(/\s+/g, ' ');
    const placeless = { city: null, country: null, country_code: null, current_page: null, source: 'centroid' } as unknown as Partial<MapMarker>;
    const persian = text('fa', fa, { ...placeless, status: 'idle', last_activity_at: at(7200) });
    for (const word of [fa.visitors.idle, fa.visitors.unknownLocation, fa.visitors.approxLocation, 'ساعت پیش']) expect(persian).toContain(word);
    expect(persian).not.toMatch(/[A-Za-z]/);
    expect(text('fa', fa, { ...placeless, status: 'unknown', last_activity_at: at(5) })).toContain(fa.visitors.just_now);
    const turkish = text('tr', tr, { ...placeless, status: 'offline', last_activity_at: at(300) });
    for (const word of [tr.visitors.offline, tr.visitors.approxLocation, '5 dakika önce']) expect(turkish).toContain(word);
  });
});
