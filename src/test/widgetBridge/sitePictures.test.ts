// The bridge never downloads a site's own pictures; the widget keeps its own
// (owner, 2026-12-23). worker/widget-bridge/targetGuard.ts
import { describe, expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import { guardBridgePage } from '../../../worker/widget-bridge/targetGuard';

async function verdicts(options?: { sitePictures?: boolean }) {
  const main = { url: () => 'https://shop.example/' };
  const widget = { url: () => 'about:blank' };
  let handler: (route: unknown) => Promise<void> = async () => {};
  const page = { on() {}, mainFrame: () => main, url: () => 'https://shop.example/', route: async (_: string, fn: typeof handler) => { handler = fn; } };
  await guardBridgePage(page as unknown as Page, options);
  return async (url: string, resourceType: string, frame: 'page' | 'widget' = 'page') => {
    let verdict = '';
    await handler({
      request: () => ({ url: () => url, resourceType: () => resourceType, isNavigationRequest: () => false, frame: () => (frame === 'page' ? main : widget) }),
      abort: async () => { verdict = 'blocked'; }, fallback: async () => { verdict = 'loaded'; },
    });
    return verdict;
  };
}

describe('widget bridge: the site’s own pictures', () => {
  it('are not downloaded, wherever the site keeps them', async () => {
    const ask = await verdicts();
    expect(await ask('https://shop.example/hero.jpg', 'image')).toBe('blocked');
    expect(await ask('https://cdn.example.net/p/1.webp', 'image')).toBe('blocked');
  });

  it('leave the widget’s pictures and everything else alone', async () => {
    const ask = await verdicts();
    expect(await ask('https://cdn2.goftino.com/static/launcher.png', 'image')).toBe('loaded');
    expect(await ask('https://storage.example/avatar.png', 'image', 'widget')).toBe('loaded');
    for (const type of ['script', 'stylesheet', 'font', 'xhr', 'websocket']) expect(await ask('https://shop.example/x', type)).toBe('loaded');
  });

  it('are kept for a widget found by hand-written selectors', async () => {
    const ask = await verdicts({ sitePictures: true });
    expect(await ask('https://shop.example/chat-icon.png', 'image')).toBe('loaded');
  });
});
