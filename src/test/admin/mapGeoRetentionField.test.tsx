/**
 * Super Admin → Map & Geo → "Raw IP retention (days)": saving a period removes
 * the raw IPs older than it, so an emptied field is never saved as 0 days.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/components/admin/MapTilesPreview', () => ({ MapTilesPreview: () => null }));

import MapGeoPage from '@/pages/admin/MapGeoPage';

const words = en.admin.mapGeo;
const SETTINGS = {
  geo: { enabled: true, default_provider: 'maxmind_local', allow_centroid_fallback: true, raw_ip_retention_days: 7, auto_enrich_on_session_create: true, cache_ttl_seconds: 2592000 },
  maxmind_local: { enabled: false, db_path: '', auto_reload: true },
  maxmind_update: { enabled: false, account_id: '', license_key: '', edition_id: 'GeoLite2-City', interval_hours: 168 },
  tiles: { url_template: 'https://tiles.example/{z}/{x}/{y}.png', attribution: '', max_zoom: 19 },
  display: {}, behavior: {}, presence: {},
};

let saves: unknown[] = [];
beforeEach(() => {
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  saves = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') saves.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ settings: SETTINGS, degraded: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('the retention field of Map & Geo', () => {
  it('is saved only as a whole number of days, never as an emptied field', async () => {
    render(<I18nProvider><MapGeoPage /></I18nProvider>);
    const field = await screen.findByLabelText<HTMLInputElement>(words.geo.rawIpRetentionDays);
    const save = () => screen.getByText(words.actions.save).closest('button') as HTMLButtonElement;
    for (const bad of ['', '-1', '366', '1.5']) {
      fireEvent.change(field, { target: { value: bad } });
      expect(field.value).toBe(bad);
      expect(save().disabled).toBe(true);
    }
    fireEvent.change(field, { target: { value: '30' } });
    fireEvent.click(save());
    await waitFor(() => expect(saves).toEqual([{ geo: { ...SETTINGS.geo, raw_ip_retention_days: 30 } }]));
  }, 20_000);
});
