/**
 * Super Admin → Map & Geo while its fields are typed: a number stays as it is
 * typed (a minus sign first, a number below the minimum on the way to one
 * above it), and a tile address with a placeholder no map can fill is named
 * on the page, which stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));

import MapGeoPage from '@/pages/admin/MapGeoPage';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const words = en.admin.mapGeo;
const SETTINGS = {
  geo: { enabled: true, default_provider: 'maxmind_local', allow_centroid_fallback: true, raw_ip_retention_days: 7, auto_enrich_on_session_create: true, cache_ttl_seconds: 2592000 },
  maxmind_local: { enabled: false, db_path: '', auto_reload: true },
  maxmind_update: { mode: 'manual', account_id: '', license_key: '', edition_id: 'GeoLite2-City', interval_hours: 168 },
  tiles: { provider: 'custom', url_template: 'https://tiles.example/{z}/{x}/{y}.png', attribution: '', min_zoom: 0, max_zoom: 19 },
  display: { height_px: 480, fill_viewport: false },
  behavior: { default_center_mode: 'auto', default_center_lat: 20, default_center_lng: 0, default_zoom: 2 },
  presence: {},
};

let saves: Array<Record<string, Record<string, unknown>>> = [];
/** What the server holds: a save is merged into it. */
let stored: Record<string, Record<string, unknown>>;
beforeEach(() => {
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  saves = [];
  stored = structuredClone(SETTINGS);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const patch = JSON.parse(String(init.body)) as Record<string, Record<string, unknown>>;
      saves.push(patch);
      for (const [section, fields] of Object.entries(patch)) stored[section] = { ...stored[section], ...fields };
    }
    return new Response(JSON.stringify({ settings: stored, degraded: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const openTab = async (name: string) => {
  render(<I18nProvider><MapGeoPage /></I18nProvider>);
  fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0, ctrlKey: false });
};
/** Selects the field and types into it, key by key, as a browser reports a number field. */
const type = (label: string, keys: string) => {
  const field = screen.getByLabelText<HTMLInputElement>(label);
  let text = '';
  for (const key of keys) {
    // What the page wrote back is what the next key is added to.
    text = (text === '' ? '' : field.value || text) + key;
    fireEvent.change(field, { target: { value: Number.isFinite(Number(text)) ? text : '' } });
  }
  return field;
};
const saveButton = () => screen.getByText(words.actions.save, { selector: 'button' }) as HTMLButtonElement;

describe('Map & Geo number fields', () => {
  it('the update interval is the number typed, never less than a day', async () => {
    await openTab(words.tabs.updates);
    const field = type(words.updates.intervalHours, '72');
    expect(field.value).toBe('72');
    fireEvent.click(saveButton());
    await waitFor(() => expect(saves.at(-1)?.maxmind_update.interval_hours).toBe(72));
    type(words.updates.intervalHours, '7');
    fireEvent.click(saveButton());
    await waitFor(() => expect(saves.at(-1)?.maxmind_update.interval_hours).toBe(24));
  }, 20_000);

  it('a coordinate typed from its minus sign keeps it', async () => {
    await openTab(words.tabs.tiles);
    const field = type(words.display.defaultLng, '-98.35');
    // An emptied field changes nothing and shows what is in use when it is left.
    expect(field.value).toBe('-98.35');
    fireEvent.change(field, { target: { value: '' } });
    expect(field.value).toBe('');
    fireEvent.blur(field);
    expect(field.value).toBe('-98.35');
    fireEvent.click(saveButton());
    await waitFor(() => expect(saves.at(-1)?.behavior.default_center_lng).toBe(-98.35));
  }, 20_000);
});

describe('a change made while its section is being saved', () => {
  it('waits for its own save', async () => {
    await openTab(words.tabs.tiles);
    type(words.display.defaultLat, '39');
    fireEvent.click(saveButton());
    type(words.display.defaultLng, '35');
    await waitFor(() => expect(saves).toHaveLength(1));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    fireEvent.blur(screen.getByLabelText(words.display.defaultLng));
    expect(screen.getByLabelText<HTMLInputElement>(words.display.defaultLng).value).toBe('35');
    fireEvent.click(saveButton());
    await waitFor(() => expect(stored.behavior).toMatchObject({ default_center_lat: 39, default_center_lng: 35 }));
  }, 20_000);
});

describe('a tile address no map can draw', () => {
  it('is named on the page and not saved; the page stays', async () => {
    await openTab(words.tabs.tiles);
    const field = screen.getByLabelText(words.tiles.urlTemplate);
    fireEvent.change(field, { target: { value: 'https://tiles.example/{z}/{x}/{y}.png?apikey={apikey}' } });
    expect(screen.getByRole('alert').textContent).toContain('{apikey}');
    expect(screen.getByText(words.preview.badUrl)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'https://{s}.tiles.example/{z}/{x}/{-y}{r}.png?apikey=1' } });
    expect(screen.queryByText(words.preview.badUrl)).toBeNull();
    expect(saveButton().disabled).toBe(false);
  }, 20_000);
});
