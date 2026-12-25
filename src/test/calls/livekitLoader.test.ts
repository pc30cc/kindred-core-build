/**
 * The LiveKit client's script in the panel (src/lib/livekit-loader.ts): a load
 * that failed is tried again with a new tag, and callers at the same time
 * share one.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const tags = () => [...document.querySelectorAll<HTMLScriptElement>('script[data-livekit-loader="1"]')];
let load: typeof import('@/lib/livekit-loader')['loadLiveKitClient'];

beforeEach(async () => {
  vi.resetModules();
  tags().forEach((s) => s.remove());
  // jsdom reports a script it does not fetch as failed by itself: only the events of the test count.
  vi.spyOn(document.head, 'appendChild').mockImplementation(((node: HTMLScriptElement) => {
    const inert = node;
    inert.type = 'text/plain';
    return HTMLElement.prototype.appendChild.call(document.head, inert);
  }) as typeof document.head.appendChild);
  load = (await import('@/lib/livekit-loader')).loadLiveKitClient;
});
afterEach(() => { vi.restoreAllMocks(); delete window.LivekitClient; });

const client = { Room: class {} } as unknown as Window['LivekitClient'];

it.each([
  ['the script did not load', 'error', undefined, 'livekit_client_load_failed'],
  ['the script brought no client', 'load', undefined, 'livekit_client_load_failed'],
  ['the script brought something else', 'load', {}, 'livekit_client_invalid'],
] as const)('%s: the next call loads it again', async (_what, event, global, message) => {
  const first = load();
  window.LivekitClient = global;
  const [old] = tags();
  old.dispatchEvent(new Event(event));
  await expect(first).rejects.toThrow(message);

  const second = load();
  expect(tags()).toHaveLength(1);
  // The browser fires a tag's events once: only a new tag brings an answer.
  expect(tags()[0]).not.toBe(old);
  window.LivekitClient = client;
  tags()[0].dispatchEvent(new Event('load'));
  await expect(second).resolves.toBe(client);
});

it('calls at the same time share one script', async () => {
  const both = [load(), load()];
  expect(tags()).toHaveLength(1);
  window.LivekitClient = client;
  tags()[0].dispatchEvent(new Event('load'));
  expect(await Promise.all(both)).toEqual([client, client]);
  await expect(load()).resolves.toBe(client);
  expect(tags()).toHaveLength(1);
});
