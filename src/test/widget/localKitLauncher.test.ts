/**
 * The Iran region's floating button (its local kit's floating-button/, ported into the
 * loader's launcher): worn by every chat widget template ONLY when the
 * bootstrap says the platform is the Iranian edition (`edition: 'iran'`).
 * An unknown edition and an older backend that sends none keep the launcher
 * exactly as it was; the International edition wears RESPOK's own button
 * (respokLauncher.test.ts).
 *
 * Boots the SHIPPED loader.js in jsdom (as publicApiBehavioral.test.ts does)
 * and checks the launcher's markup, classes and badge; and proves the
 * loader's copy of the kit is byte-identical with shared/localKitLauncher.ts,
 * the operator preview's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LOCAL_KIT_LAUNCHER_CHAT_GLYPH,
  LOCAL_KIT_LAUNCHER_CLOSE_GLYPH,
  LOCAL_KIT_LAUNCHER_CSS,
  LOCAL_KIT_LAUNCHER_PING,
} from '../../../shared/localKitLauncher';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const LOADER_SRC = read('public/widget/loader.js');

const OLD_LAUNCHER_HTML =
  '<svg class="chat-icon" viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>' +
  '<svg class="close-icon" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"></path></svg>';

function jsonResponse(payload: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(payload), text: () => Promise.resolve(JSON.stringify(payload)), headers: { get: () => null } };
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

async function boot(config: Record<string, unknown>) {
  (window as unknown as Record<string, unknown>).__gs_id = 'ws-test';
  (window as unknown as Record<string, unknown>).__gs_api_base = 'https://api.test';
  (window as unknown as { fetch: unknown }).fetch = vi.fn((url: string) => {
    const u = String(url);
    if (u.includes('/api/widget/bootstrap')) return Promise.resolve(jsonResponse({ session_token: 't', workspace_id: 'ws-test', availability: { state: 'online' } }));
    if (u.includes('/api/widget/config')) {
      return Promise.resolve(jsonResponse({ enabled: true, features: { chat: true }, primaryColor: '#3B82F6', templateId: 'default', locale: 'fa', fab: {}, ...config }));
    }
    return Promise.resolve(jsonResponse({}));
  });
  new Function(LOADER_SRC).call(window);
  await flush();
  const root = document.querySelector('gs-widget')!.shadowRoot!;
  return { root, launcher: root.querySelector('.launcher') as HTMLButtonElement };
}

beforeEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  for (const key of Object.keys(window)) {
    if (key.indexOf('__gs') === 0) delete (window as unknown as Record<string, unknown>)[key];
  }
});
afterEach(() => vi.restoreAllMocks());

describe('the loader carries the kit byte-for-byte', () => {
  it('its CSS and glyphs are the shared module\'s (the preview\'s) exactly', () => {
    const literal = (name: string) => {
      const m = new RegExp(`var ${name} = ("(?:[^"\\\\]|\\\\.)*");`).exec(LOADER_SRC);
      expect(m, name).not.toBeNull();
      return JSON.parse(m![1]) as string;
    };
    expect(literal('LOCAL_KIT_CSS')).toBe(LOCAL_KIT_LAUNCHER_CSS);
    expect(literal('LOCAL_KIT_CHAT_GLYPH')).toBe(LOCAL_KIT_LAUNCHER_CHAT_GLYPH);
    expect(literal('LOCAL_KIT_CLOSE_GLYPH')).toBe(LOCAL_KIT_LAUNCHER_CLOSE_GLYPH);
    expect(literal('LOCAL_KIT_PING')).toBe(LOCAL_KIT_LAUNCHER_PING);
    expect(read('src/components/app/widget/WidgetLivePreview.tsx')).toContain('LOCAL_KIT_LAUNCHER_CSS');
  });

  it('draws the badge\'s digits in the widget\'s Persian face, never Vazirmatn', () => {
    expect(LOCAL_KIT_LAUNCHER_CSS).toContain("font:800 13px/24px IRANSansWY,IRANSans,Tahoma,'Segoe UI',sans-serif");
    expect(LOCAL_KIT_LAUNCHER_CSS).not.toMatch(/Vazirmatn/i);
    expect(LOADER_SRC).not.toMatch(/Vazirmatn/i);
  });

  it('the kit\'s square has the brand\'s 18px corners; every other launcher\'s square keeps 16px', () => {
    expect(LOCAL_KIT_LAUNCHER_CSS.endsWith('.launcher.lk-kit.square{border-radius:18px;}')).toBe(true);
    expect(LOADER_SRC).toContain('".launcher.square{border-radius:16px;}",');
  });

  it('honours reduced motion and adds no global script or inline handler', () => {
    expect(LOCAL_KIT_LAUNCHER_CSS).toContain('@media(prefers-reduced-motion:reduce)');
    expect(LOCAL_KIT_LAUNCHER_CSS).toContain('linear-gradient(140deg,#22D3B4,#0B7D6C)');
    expect(LOCAL_KIT_LAUNCHER_CSS).toContain('background:#FFB423');
    expect(LOADER_SRC).not.toContain('LocalKitLauncher');
    expect(LOCAL_KIT_LAUNCHER_CHAT_GLYPH + LOCAL_KIT_LAUNCHER_CLOSE_GLYPH).not.toMatch(/\son[a-z]+=/i);
  });
});

describe('the launcher per edition', () => {
  // The International edition wears RESPOK's own button instead
  // (src/test/widget/respokLauncher.test.ts), never the local kit's.
  it('international: never the local kit', async () => {
    const { root, launcher } = await boot({ edition: 'international', templateId: 'intl' });
    expect(launcher.classList.contains('lk-kit')).toBe(false);
    expect(root.querySelector('style[data-lk-kit]')).toBeNull();
  });

  it.each([
    ['unknown (null)', { edition: null }],
    ['an older backend (no edition)', {}],
  ])('%s: exactly the old launcher, no kit style', async (_name, extra) => {
    const { root, launcher } = await boot(extra);
    expect(launcher.className.replace(/ enter$/, '')).toBe('launcher bottom-right revealed');
    expect(launcher.innerHTML).toBe(OLD_LAUNCHER_HTML);
    expect(root.querySelector('style[data-lk-kit]')).toBeNull();
    expect(root.querySelector('.shell')!.getAttribute('style')).toContain('--gs-fab-size: 56px');
  });

  it('Iran: the kit\'s gradient, bubble and chevron at 60px, with its stylesheet', async () => {
    const { root, launcher } = await boot({ edition: 'iran' });
    expect(launcher.classList.contains('lk-kit')).toBe(true);
    expect(launcher.classList.contains('lk-kit-brand')).toBe(true);
    expect(launcher.classList.contains('lk-kit-offline')).toBe(false);
    expect(launcher.querySelector('svg.chat-icon.lk-kit-glyph .lk-kit-body')).not.toBeNull();
    expect(launcher.querySelectorAll('svg.chat-icon .lk-kit-dot')).toHaveLength(3);
    expect(launcher.querySelector('svg.close-icon.lk-kit-glyph .lk-kit-chev')).not.toBeNull();
    expect(root.querySelector('style[data-lk-kit]')!.textContent).toBe(LOCAL_KIT_LAUNCHER_CSS);
    expect(root.querySelector('.shell')!.getAttribute('style')).toContain('--gs-fab-size: 60px');
  });

  // The kit belongs to the edition, not to a template: every template the
  // Iranian edition offers (and an id it never offers) wears it.
  it.each(['t1', 't2', 'intl', ''])('Iran with the template id %j wears the kit', async (templateId) => {
    const { root, launcher } = await boot({ edition: 'iran', templateId });
    expect(launcher.classList.contains('lk-kit')).toBe(true);
    expect(launcher.querySelector('svg.chat-icon.lk-kit-glyph')).not.toBeNull();
    expect(root.querySelector('style[data-lk-kit]')!.textContent).toBe(LOCAL_KIT_LAUNCHER_CSS);
  });

  it('Iran honours the workspace\'s colour, icon, size and position', async () => {
    const { root, launcher } = await boot({
      edition: 'iran', primaryColor: '#E11D48', position: 'bottom-left',
      fab: { icon: 'headset', scale: 120, iconColor: '#111111' },
    });
    expect(launcher.classList.contains('lk-kit')).toBe(true);
    expect(launcher.classList.contains('lk-kit-brand')).toBe(false);
    expect(launcher.classList.contains('bottom-left')).toBe(true);
    expect(launcher.style.color).toBe('rgb(17, 17, 17)');
    // Its own icon at rest; the kit's chevron for "open".
    expect(launcher.querySelector('svg.chat-icon')!.classList.contains('lk-kit-glyph')).toBe(false);
    expect(launcher.querySelector('svg.close-icon.lk-kit-glyph')).not.toBeNull();
    expect(root.querySelector('.shell')!.getAttribute('style')).toContain('--gs-fab-size: 72px');
    expect((root.querySelector('.shell') as HTMLElement).style.getPropertyValue('--gs-primary')).toBe('#E11D48');
  });

  it('Iran keeps a custom launcher image over the kit\'s bubble', async () => {
    const { launcher } = await boot({ edition: 'iran', fab: { imageUrl: 'https://cdn.example/fab.png' } });
    expect(launcher.classList.contains('has-image')).toBe(true);
    expect(launcher.querySelector('img.fab-img')!.getAttribute('src')).toBe('https://cdn.example/fab.png');
    expect(launcher.querySelector('svg.chat-icon.lk-kit-glyph')).not.toBeNull();
  });

  it('Iran outside working hours: the kit\'s offline look (only with the kit\'s colours)', async () => {
    const { launcher } = await boot({ edition: 'iran', availability: { state: 'offline' } });
    expect(launcher.classList.contains('lk-kit-offline')).toBe(true);
  });

  it('Iran: the unread badge is saffron-styled with Persian digits in Persian', async () => {
    await boot({ edition: 'iran', locale: 'fa' });
    (window as unknown as { __gs: { push: (c: unknown[]) => void } }).__gs.push(['setUnread', 3]);
    const launcher = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.launcher')!;
    expect(launcher.querySelector('.badge')!.textContent).toBe('۳');
    expect(launcher.classList.contains('lk-kit-nudge')).toBe(true);
  });

  it('International: the badge keeps Latin digits and no nudge', async () => {
    await boot({ edition: 'international', templateId: 'intl', locale: 'fa' });
    (window as unknown as { __gs: { push: (c: unknown[]) => void } }).__gs.push(['setUnread', 3]);
    const launcher = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.launcher')!;
    expect(launcher.querySelector('.badge')!.textContent).toBe('3');
    expect(launcher.classList.contains('lk-kit-nudge')).toBe(false);
  });
});

// The kit's full motion set (floating-button/web/ launcher stylesheet): the
// entrance, the typing dots, the attention ping and the open/close morph,
// with the kit's timings and easings, all switched off by reduced motion.
describe('the kit\'s animations', () => {
  it('carries the kit\'s keyframes, timings and easings', () => {
    const css = LOCAL_KIT_LAUNCHER_CSS;
    // Entrance: the button springs in, the bubble grows, the dots appear.
    expect(css).toContain('.launcher.lk-kit.lk-kit-enter{animation:lk-kit-fab-in .62s cubic-bezier(.2,1.25,.4,1) backwards;}');
    expect(css).toContain('animation:lk-kit-body-in .5s cubic-bezier(.2,1.2,.4,1) .12s backwards;');
    expect(css).toContain('@keyframes lk-kit-fab-in{0%{opacity:0;transform:translateY(18px) scale(.6);}100%{opacity:1;transform:none;}}');
    expect(css).toContain('@keyframes lk-kit-body-in{0%{opacity:0;transform:scale(.7);}100%{opacity:1;transform:none;}}');
    // Typing: the dots bob in turn, never while the panel is open.
    expect(css).toContain('.launcher.lk-kit.lk-kit-typing:not(.open) .lk-kit-dot,.launcher.lk-kit.lk-kit-typing:not(.open):hover .lk-kit-dot{animation:lk-kit-type 1.3s ease-in-out infinite;}');
    expect(css).toContain('@keyframes lk-kit-type{0%,60%,100%{transform:none;opacity:.55;}25%{transform:translateY(-2.5px);opacity:1;}}');
    // Ping: a turquoise ring spreads twice.
    expect(css).toContain('.launcher.lk-kit.lk-kit-pinging:not(.open) .lk-kit-ping{animation:lk-kit-ping 1.8s cubic-bezier(.2,.6,.3,1) 2;}');
    expect(css).toContain('@keyframes lk-kit-ping{0%{opacity:.6;transform:scale(1);}100%{opacity:0;transform:scale(1.75);}}');
    expect(css).toContain('--lk-kit-ring:#16C7A8;');
    // Open/close morph (the kit.s open lottie): bubble -35deg
    // to .3 in 200ms, chevron from 45deg/.6 in 260ms after 60ms; on close
    // the dots come back one by one.
    expect(css).toContain('.launcher.lk-kit.open svg.chat-icon.lk-kit-glyph{display:block;opacity:0;transform:rotate(-35deg) scale(.3);}');
    expect(css).toContain('transform:rotate(45deg) scale(.6);');
    expect(css).toContain('transition:transform .26s cubic-bezier(.2,.9,.3,1.2) .06s,opacity .2s ease .06s;');
    expect(css).toContain('.launcher.lk-kit.lk-kit-closing:not(.open) .lk-kit-dot{animation:lk-kit-dot-in .26s cubic-bezier(.3,1.45,.5,1) backwards;}');
    // Reduced motion stops every one of them.
    expect(css).toMatch(/@media\(prefers-reduced-motion:reduce\)\{\.launcher\.lk-kit,\.launcher\.lk-kit \*\{animation:none!important;\}/);
    // No Lottie player, no new global.
    expect(LOADER_SRC).not.toMatch(/lottie|bodymovin/i);
  });

  it('Iran: the kit\'s entrance instead of the slide-up, then one ping 6s later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    (window as unknown as Record<string, unknown>).__gs_id = 'ws-test';
    (window as unknown as Record<string, unknown>).__gs_api_base = 'https://api.test';
    (window as unknown as { fetch: unknown }).fetch = vi.fn((url: string) => Promise.resolve(jsonResponse(
      String(url).includes('/api/widget/bootstrap')
        ? { session_token: 't', workspace_id: 'ws-test', availability: { state: 'online' } }
        : { enabled: true, features: { chat: true }, primaryColor: '#3B82F6', templateId: 'default', locale: 'fa', fab: {}, edition: 'iran' },
    )));
    new Function(LOADER_SRC).call(window);
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0);
    const launcher = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.launcher')!;
    expect(launcher.classList.contains('lk-kit-enter')).toBe(true);
    expect(launcher.classList.contains('enter')).toBe(false);
    expect(launcher.querySelector('.lk-kit-ping')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1500);
    expect(launcher.classList.contains('lk-kit-enter')).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(launcher.classList.contains('lk-kit-pinging')).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(launcher.classList.contains('lk-kit-pinging')).toBe(false);
    vi.useRealTimers();
  });

  it('the runtime\'s operator-typing signal reaches the launcher (optional on both sides)', () => {
    const runtime = read('public/widget/runtime.js');
    expect(LOADER_SRC).toContain('setOperatorTyping: setOperatorTyping,');
    expect(LOADER_SRC).toMatch(/if \(LOCAL_KIT && launcherEl\.classList\.contains\("lk-kit"\)\) launcherEl\.classList\.toggle\("lk-kit-typing", !!on\);/);
    expect(runtime).toContain("if (shell && typeof shell.setOperatorTyping === 'function')");
    expect(runtime).toMatch(/function showOperatorTyping\(p\) \{\s+\/\/[^\n]*\n\s+launcherTyping\(true\);/);
  });

  it.each([
    ['International', { edition: 'international', templateId: 'intl' }],
    ['unknown', { edition: null }],
  ])('%s: none of it', async (_name, extra) => {
    const { launcher } = await boot(extra);
    expect(launcher.classList.contains('lk-kit-enter')).toBe(false);
    expect(launcher.querySelector('.lk-kit-ping')).toBeNull();
  });
});
