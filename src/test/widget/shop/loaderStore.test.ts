/**
 * The loader and the store's own script tag (docs/visitor-widget/P4.md §5.6):
 * what the plugin wrote into it reaches the runtime, and on a page that is no
 * store's nothing is made up.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LOADER = readFileSync(resolve(process.cwd(), 'public/widget/loader.js'), 'utf8');
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const w = window as unknown as Record<string, unknown>;
const tick = async (n = 16) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const asset = (name: string) => `https://cdn.test/widget/${name}`;
const CONFIG = {
  enabled: true, features: { chat: true }, templateId: 'default', locale: 'en', loaderVersion: 'lv1',
  styleUrl: asset('runtime.0123abcd.css'), runtimeUrl: asset('runtime.0123abcd.js'), presentationRegistryUrl: asset('presentation-registry.0123abcd.js'),
  presentationUrl: asset('presentation-default.0123abcd.js'), presentationStyleUrl: asset('presentation-default.0123abcd.css'),
};

/** Every file comes at once. */
function arrives(target: Node) {
  const real = target.appendChild.bind(target);
  vi.spyOn(target, 'appendChild').mockImplementation(((node: HTMLElement) => {
    if (/^(SCRIPT|LINK)$/.test(node.tagName)) setTimeout(() => node.dispatchEvent(new Event('load')), 0);
    return real(node);
  }) as never);
}

/** What the runtime is started with, on a page whose script tag has these attributes. */
async function started(attributes: Record<string, string>, moves?: string): Promise<Record<string, unknown>> {
  const tag = document.createElement('script');
  tag.type = 'text/plain';
  tag.src = asset('loader.js');
  for (const [name, value] of Object.entries({ 'data-workspace-id': WS, 'data-api-base': 'https://api.test', ...attributes })) tag.setAttribute(name, value);
  document.body.appendChild(tag);
  w.fetch = vi.fn((url: string) => Promise.resolve({
    ok: true, status: 200, headers: { get: () => null },
    json: () => Promise.resolve(String(url).includes('/api/widget/boot')
      ? { session_token: 't', workspace_id: WS, protocol: 3, availability: { state: 'online' }, config: CONFIG } : {}),
  }));
  arrives(document.head);
  new Function(LOADER).call(window);
  if (moves) history.pushState(null, '', moves);
  await tick();
  const root = document.querySelector('gs-widget')!.shadowRoot!;
  arrives(root);
  w.__gs_presentation_default = { prepare: () => Promise.resolve(), create: () => ({}) };
  w.__gs_presentation_registry = { resolve: () => ({ globalKey: '__gs_presentation_default' }) };
  const init = vi.fn((_config: Record<string, unknown>) => ({ open() {}, close() {}, toggle() {}, isOpen: () => true }));
  w.__gs_runtime = { init };
  (root.querySelector('.launcher') as HTMLButtonElement).click();
  await tick();
  expect(init).toHaveBeenCalledTimes(1);
  return init.mock.calls[0][0]._store as Record<string, unknown>;
}

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  for (const key of Object.keys(window)) if (key.startsWith('__gs')) delete w[key];
  history.replaceState(null, '', '/product/runner?color=black');
});
afterEach(() => { vi.restoreAllMocks(); });

it('hands the address of the cart, the product of the page and the page itself to the runtime', async () => {
  expect(await started({ 'data-commerce-cart-url': '/?wc-ajax=webyar_cart', 'data-commerce-product': '42' }))
    .toEqual({ cart: '/?wc-ajax=webyar_cart', product: '42', page: '/product/runner?color=black' });
});

it('keeps the page the product was written for, also when the site moved on without a load', async () => {
  expect(await started({ 'data-commerce-product': '42' }, '/product/socks')).toMatchObject({ product: '42', page: '/product/runner?color=black' });
  expect(location.pathname).toBe('/product/socks');
});

it('has none on a page without them', async () => {
  expect(await started({})).toEqual({ cart: null, product: null, page: '/product/runner?color=black' });
});
