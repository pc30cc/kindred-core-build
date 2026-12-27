/**
 * A deploy says nothing to the people who have the panel open (owner,
 * 2026-12-27, both brands): src/lib/pwa.ts shows no "new version" toast and
 * never reloads a page. The new service worker takes over when a page opens
 * and no other tab is there to lose its files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast, toasts: [] }) }));
vi.mock('@/lib/native', () => ({ isNativePlatform: () => false }));

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');

type Registration = { active: object | null; waiting: { postMessage: ReturnType<typeof vi.fn> } | null; addEventListener: ReturnType<typeof vi.fn> };

async function openPage(registration: Registration) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: {}, register: vi.fn(async () => registration), addEventListener: vi.fn(), getRegistrations: vi.fn(async () => []) },
  });
  const { registerServiceWorker } = await import('@/lib/pwa');
  registerServiceWorker();
  window.dispatchEvent(new Event('load'));
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('PROD', true);
  vi.stubGlobal('location', { hostname: 'app.example', search: '', reload: vi.fn() });
  toast.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); Reflect.deleteProperty(navigator, 'serviceWorker'); });

describe('after a deploy', () => {
  it('a page that opens lets the waiting worker take over, without a word or a reload', async () => {
    const waiting = { postMessage: vi.fn() };
    await openPage({ active: {}, waiting, addEventListener: vi.fn() });
    expect(waiting.postMessage).toHaveBeenCalledWith('ACTIVATE_WHEN_ALONE');
    expect(toast).not.toHaveBeenCalled();
    expect(window.location.reload).not.toHaveBeenCalled();
  });

  it('a page that is already open hears nothing', async () => {
    const registration = { active: {}, waiting: null, addEventListener: vi.fn() };
    await openPage(registration);
    expect(registration.addEventListener).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('the text is gone in every language', () => {
    for (const l of ['en', 'fa', 'tr']) expect(read(`src/i18n/locales/${l}.ts`), l).not.toContain('appUpdate:');
    expect(existsSync(resolve(process.cwd(), 'src/components/common/AppUpdateToast.tsx'))).toBe(false);
  });
});

describe('the worker takes over', () => {
  async function ask(windows: number) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const self = {
      location: { origin: 'https://app.example' },
      addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => Array.from({ length: windows }, () => ({}))) },
    };
    const source = read('scripts/pwa/service-worker-template.js')
      .replace(/__BUILD_ID__/g, 'test').replace(/__PRECACHE_URLS__/g, '[]').replace(/__LAZY_URLS__/g, '[]');
    new Function('self', 'caches', 'fetch', source)(self, {}, vi.fn());
    let done: Promise<unknown> = Promise.resolve();
    listeners.message({ data: 'ACTIVATE_WHEN_ALONE', waitUntil: (p: Promise<unknown>) => { done = p; } });
    await done;
    expect(self.clients.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
    return self.skipWaiting;
  }

  it('when the page that asks is the only one', async () => {
    expect(await ask(1)).toHaveBeenCalledTimes(1);
  });

  it('not while another tab may still need the old files', async () => {
    expect(await ask(2)).not.toHaveBeenCalled();
  });
});
