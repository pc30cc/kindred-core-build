import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * Widget design contract lock.
 *
 * These tests do NOT merely assert that an element exists — they lock the
 * exact values taken from the design source, so a
 * future refactor cannot silently drift the typography, the chat header box
 * or the composer geometry.
 */

const RUNTIME_CSS = readFileSync('public/widget/runtime.css', 'utf8');
const PRES_CSS = readFileSync('public/widget/presentation-default.css', 'utf8');
const PRES_FONTS_CSS = readFileSync('public/widget/presentation-default-fonts.css', 'utf8');
const RUNTIME_JS = readFileSync('public/widget/runtime.js', 'utf8');
const REGISTRY_SRC = readFileSync('public/widget/presentation-registry.js', 'utf8');
const RENDERER_SRC = readFileSync('public/widget/presentation-default.js', 'utf8');

type WidgetRenderer = {
  chatFrameHtml: (viewModel: Record<string, unknown>) => string;
  kbHtml: (viewModel: Record<string, unknown>) => string;
  prechatFormHtml: (identity: Record<string, unknown>, config: Record<string, unknown>, locale: string) => string;
};
type WidgetTestWindow = Window & {
  __gs_presentation_default: { create: (environment: Record<string, unknown>) => WidgetRenderer };
};

function renderer(cfgExtra: Record<string, unknown> = {}) {
  // eslint-disable-next-line no-new-func
  new Function(REGISTRY_SRC).call(window);
  // eslint-disable-next-line no-new-func
  new Function(RENDERER_SRC).call(window);
  return (window as unknown as WidgetTestWindow).__gs_presentation_default.create({
    t: (k: string) => k,
    escapeHtml: (v: unknown) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string),
    config: {
      brandName: 'Acme',
      platformName: 'Acme Platform',
      launcherText: 'با ما گفتگو کنید',
      attachments: { enabled: true, voiceNotesEnabled: true },
      composer: { emojiEnabled: true },
      ...cfgExtra,
    },
    locale: 'fa',
    primaryColor: '#1f93ff',
  });
}

function chatDom(vm: Record<string, unknown> = {}) {
  // jsdom has neither MediaRecorder nor getUserMedia; the design's mic button
  // is gated on real voice support, so stub it for the markup contract.
  Object.defineProperty(window, 'MediaRecorder', { value: class MediaRecorderStub {}, configurable: true });
  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => {} }, configurable: true });
  }
  const R = renderer();
  const el = document.createElement('div');
  el.innerHTML = R.chatFrameHtml({
    config: { attachments: { enabled: true, voiceNotesEnabled: true }, composer: { emojiEnabled: true } },
    brandName: 'Acme',
    headerTitle: 'با ما گفتگو کنید',
    chatEnabled: true,
    locale: 'fa',
    ...vm,
  });
  return el;
}

describe('typography ownership', () => {
  it('core runtime.css declares no font-family and loads no webfont', () => {
    expect(RUNTIME_CSS).not.toMatch(/font-family\s*:/);
    expect(RUNTIME_CSS).not.toMatch(/@font-face/);
    expect(RUNTIME_CSS).not.toMatch(/Vazirmatn/);
  });

  it('keeps ALL font faces in ONE presentation-owned asset, never in the template CSS', () => {
    // Template stylesheet: typography rules only — no faces, no font files.
    expect(PRES_CSS).not.toMatch(/@font-face/);
    expect(PRES_CSS).not.toMatch(/base64,/);
    expect(PRES_CSS).not.toMatch(/url\(['"]?[^)]*\.woff2/);
    expect(PRES_CSS).toMatch(/\.shell \*\s*\{\s*\n?\s*font-family: 'IRANSansWY'/);
    expect(PRES_CSS).toMatch(/font-family: 'InterWY'/);

    // Font asset: the faces, each its own (build-hashed) file; no inlined bytes.
    const faces = PRES_FONTS_CSS.match(/@font-face\s*\{[^}]*'IRANSansWY'[^}]*\}/g) || [];
    expect(faces.length).toBe(4);
    expect(PRES_FONTS_CSS).not.toMatch(/data:|base64,/);
    for (const w of [400, 500, 600, 700]) {
      expect(
        faces.some((f) => new RegExp(`font-weight:\\s*${w}\\b`).test(f) && /url\(fonts\/iransans-\d{3}\.woff2\)/.test(f)),
      ).toBe(true);
    }
    expect(PRES_FONTS_CSS).toMatch(/font-family: 'InterWY'[^}]*font-weight: 500/);
  });

  it('maps the design 600 and 700 weights to the same licensed Bold file', () => {
    const faces = PRES_FONTS_CSS.match(/@font-face\s*\{[^}]*'IRANSansWY'[^}]*\}/g) || [];
    const src = (w: number) => {
      const f = faces.find((x) => new RegExp(`font-weight:\\s*${w}\\b`).test(x));
      return f ? (f.match(/url\(([^)]+)\)/) || [])[1] : undefined;
    };
    expect(src(600)).toBe('fonts/iransans-700.woff2');
    expect(src(700)).toBe('fonts/iransans-700.woff2');
  });

  it('exposes the font asset generically through the registry descriptor', () => {
    expect(REGISTRY_SRC).toContain("fonts: 'presentation-default-fonts.css'");
    const loader = readFileSync('public/widget/loader.js', 'utf8');
    // The loader must stay template-agnostic: no font family, no fixed path.
    // The one exception is the Iranian edition's own launcher kit (stripped
    // from the RESPOK build): its unread badge names the edition's Persian
    // face first (owner decision 2026-10-17; no Vazirmatn in the widget).
    const outsideKit = loader.replace(/\/\* @iran-kit:begin \*\/[\s\S]*?\/\* @iran-kit:end \*\//g, '');
    expect(outsideKit).not.toContain('IRANSans');
    expect(loader).not.toMatch(/Vazirmatn/i);
    expect(loader).not.toContain('/widget/fonts.css');
    expect(loader).toContain('presentationFontsUrl');
    // The font stylesheet loads only for an opened panel or a visible nudge:
    // once it is in, the launcher's own text would start downloading faces.
    expect(loader).not.toContain('injectPresentationFonts(config.presentationFontsUrl');
    expect(loader).toContain('injectPresentationFonts(configData.presentationFontsUrl');
    // Call widget consumes a server-provided asset URL, not the chat path.
    // The consumption sits in the presentation module now, not the runtime —
    // which is what the rule above asks for, so the runtime is checked for
    // the absence of font knowledge and the presentation module for the
    // presence of the server-provided URL.
    const callRuntime = readFileSync('public/call-widget/runtime.js', 'utf8');
    expect(callRuntime).not.toContain('/widget/fonts.css');
    expect(callRuntime).not.toContain('IRANSans');

    const callPresentation = readFileSync('public/call-widget/presentation-default.js', 'utf8');
    expect(callPresentation).toContain('font_style_url');
    expect(callPresentation).not.toContain('/widget/fonts.css');
    // Family names live only in the skins' CSS: the core warms the faces the
    // root's computed stack names, and the panel module names none either.
    const callPanel = readFileSync('public/call-widget/presentation-default-panel.js', 'utf8');
    for (const [file, src] of [['presentation-default.js', callPresentation], ['presentation-default-panel.js', callPanel]]) {
      for (const family of ['IRANSans', 'Figtree', 'InterWY', 'Vazirmatn', 'DM Mono']) expect(src, `${file} names ${family}`).not.toContain(family);
    }
    // And the server is the one that names it.
    expect(readFileSync('server/routes/callWidget.ts', 'utf8')).toContain('font_style_url:');
    const callCss = readFileSync('public/call-widget/runtime.css', 'utf8');
    expect(callCss).not.toMatch(/@font-face/);
    // Nor any of its presentation stylesheets: they load inside the shadow
    // root, where faces are not used; the document-level fonts stylesheet
    // (the loader's build names it, else the bootstrap's font_style_url)
    // has them.
    const callSheets = readdirSync('public/call-widget').filter((f) => /^presentation-[a-z0-9-]+\.css$/.test(f));
    expect(callSheets).toEqual(expect.arrayContaining(['presentation-default.css', 'presentation-intl.css', 'presentation-default-panel.css']));
    // WebYar's English and Turkish read InterWY first, its Persian IRANSans
    // first (the chat's WebYar stacks); Respok's Figtree first, IRANSans in RTL.
    const wy = readFileSync('public/call-widget/presentation-default.css', 'utf8');
    expect(wy).toMatch(/\.ccw-presentation-default \{ --font: 'InterWY', 'IRANSansWY',/);
    expect(wy).toMatch(/\.ccw-presentation-default\[dir="rtl"\] \{ --font: 'IRANSansWY', 'InterWY',/);
    const rp = readFileSync('public/call-widget/presentation-intl.css', 'utf8');
    expect(rp).toMatch(/--font: 'FigtreeWY', 'IRANSansWY',/);
    expect(rp).toMatch(/\.ccw-presentation-intl\[dir="rtl"\] \{ --font: 'IRANSansWY', 'FigtreeWY',/);
    expect(readFileSync('public/call-widget/presentation-default-panel.css', 'utf8')).toMatch(/\.code \{ font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;/);
    for (const f of callSheets) {
      expect(readFileSync(`public/call-widget/${f}`, 'utf8'), f).not.toMatch(/@font-face|\.woff2/);
    }
  });

  it('keeps all controls on presentation-owned inherited typography', () => {
    expect(PRES_CSS).toMatch(/\.shell \*\s*\{[^}]*font-family:\s*'IRANSansWY'/);
    expect(RUNTIME_CSS).toMatch(/button\s*\{[^}]*font:\s*inherit/);
    expect(RUNTIME_CSS).toMatch(/input,\s*\n?textarea\s*\{[^}]*font:\s*inherit/);
  });
});

describe('chat header design contract', () => {
  it('titles the header with the workspace brand, never launcher_text', () => {
    const el = chatDom();
    const header = el.querySelector('[data-chat-header]')!;
    expect(header.textContent).toContain('Acme');
    expect(el.innerHTML).not.toContain('با ما گفتگو کنید');
  });

  it('core no longer derives the header title from launcherText', () => {
    expect(RUNTIME_JS).not.toMatch(/headerTitle\s*=\s*\(config\.launcherText/);
  });

  it('locks the design header box', () => {
    expect(PRES_CSS).toMatch(/\.wy-head-chat\s*\{[^}]*padding:\s*16px/);
    // The close button (12px from the end, 40px wide) has its own room; a longer language takes two lines.
    expect(PRES_CSS).toMatch(/\.wy-head-chat\s*\{[^}]*padding-inline-end:\s*60px/);
    expect(PRES_CSS).toMatch(/\.wy-head-article\s*\{[^}]*padding-inline-end:\s*60px/);
    expect(PRES_CSS).toMatch(/\.wy-head-chat \.wy-head-sub\s*\{[^}]*white-space:\s*normal/);
    expect(PRES_CSS).not.toMatch(/\.wy-head-chat\s*\{[^}]*height:\s*68px/);
    expect(PRES_CSS).not.toMatch(/\.wy-head-chat\s*\{[^}]*border-bottom/);
    expect(PRES_CSS).toMatch(/\.wy-head-chat \.wy-back\s*\{[^}]*padding:\s*4px/);
    expect(PRES_CSS).toMatch(/\.wy-avatar\s*\{[^}]*width:\s*44px/);
    expect(PRES_CSS).toMatch(/\.wy-head-chat \.wy-head-title\s*\{[^}]*font-size:\s*16px/);
    expect(PRES_CSS).toMatch(/\.wy-head-chat \.wy-head-sub\s*\{[^}]*font-size:\s*13px/);

    expect(PRES_CSS).toMatch(/\.wy-head-chat \.wy-online-dot\s*\{[^}]*width:\s*8px/);
  });
});

describe('typing state', () => {
  // I-09: `default` shows the operator typing above the composer (it was for
  // screen readers only); hidden until Core shows it, and still no row in the thread.
  it('keeps the typing hooks as a visible row above the composer, hidden at rest', () => {
    const el = chatDom();
    expect(el.querySelectorAll('[data-typing-row]').length).toBe(1);
    expect(el.querySelectorAll('[data-typing-label]').length).toBe(1);
    const row = el.querySelector('[data-typing-row]')!;
    expect(row.classList.contains('sr-only')).toBe(false);
    expect(row.hasAttribute('hidden')).toBe(true);
    expect(row.getAttribute('aria-live')).toBe('polite');
    expect(row.querySelector('.typing-dots')).not.toBeNull();
    expect(el.querySelector('[data-composer-zone]')!.contains(row)).toBe(true);
    expect(el.querySelectorAll('.typing-row').length).toBe(0);
    expect(PRES_CSS).toMatch(/\.wy-typing\[hidden\]\s*\{\s*display:\s*none/);
  });
});

describe('composer design contract', () => {
  it('keeps the whole composer in ONE pill: mic, textarea, then actions', () => {
    const el = chatDom();
    const bar = el.querySelector('[data-input-bar]')!;
    const wrap = el.querySelector('[data-input-wrap]')!;
    expect(bar.querySelector(':scope > [data-mic-btn]')).toBeNull();
    // The pill is a column of at most two rows: a pending attachment
    // preview, and the row the visitor writes on. Mic opens that row, ahead
    // of the textarea.
    const row = wrap.querySelector('[data-input-row]')!;
    expect(row).toBeTruthy();
    expect(row.firstElementChild!.getAttribute('data-mic-btn')).not.toBeNull();
    expect(row.compareDocumentPosition(row.querySelector('[data-msg-input]')!)
      & Node.DOCUMENT_POSITION_CONTAINED_BY).toBeTruthy();
    // Nothing else may sit loose in the pill beside those two rows.
    expect(Array.from(wrap.children).map((c) => c.className)).toEqual(
      expect.arrayContaining(['input-row']),
    );
    expect(wrap.querySelector('.composer-actions-start [data-send-btn]')).toBeTruthy();
    expect(wrap.querySelector('.composer-actions-start [data-attach-btn]')).toBeTruthy();
    expect(wrap.querySelector('.composer-actions-start [data-emoji-btn]')).toBeTruthy();
    expect(el.querySelector('[data-escalate-btn]')).toBeNull();
  });

  it('uses a real single-row textarea', () => {
    const input = chatDom().querySelector('[data-msg-input]') as HTMLTextAreaElement;
    expect(input.tagName).toBe('TEXTAREA');
    expect(input.getAttribute('rows')).toBe('1');
  });

  it('no control enters or leaves the row when a draft starts', () => {
    // Superseded design rule: mic and send used to swap on draft state, which
    // moved every neighbouring button mid-sentence. Send now stays mounted
    // and merely reads as inactive.
    expect(PRES_CSS).not.toMatch(/\.input-bar:not\(\.has-draft\) \.send-btn\s*\{\s*display:\s*none/);
    expect(PRES_CSS).not.toMatch(/\.input-bar\.has-draft \.mic-btn\s*\{\s*display:\s*none/);
    expect(PRES_CSS).toMatch(/\.input-bar:not\(\.has-draft\) \.send-btn\s*\{\s*opacity:/);
  });

  it('send sits next to attach in one fixed action group', () => {
    const wrap = chatDom().querySelector('[data-input-wrap]')!;
    const group = wrap.querySelector('.composer-actions-start')!;
    const order = Array.from(group.children)
      .filter((c) => c.tagName === 'BUTTON')
      .map((c) => (c as HTMLElement).className);
    // Document order send → attach → emoji paints, in the RTL widget, as
    // emoji · attach · send left-to-right, putting send on attach's right.
    expect(order).toEqual(['send-btn', 'attach-btn', 'emoji-btn']);
    expect(wrap.querySelector('.composer-actions-end')).toBeNull();
  });

  it('locks base composer geometry and the scoped chat refresh', () => {
    expect(PRES_CSS).toMatch(/\.composer-zone\s*\{[^}]*background:\s*var\(--wy-surface\)/);
    expect(PRES_CSS).toMatch(/\.composer-zone\s*\{[^}]*padding:\s*8px 16px/);
    expect(PRES_CSS).toMatch(/\.input-bar\s*\{[^}]*align-items:\s*center/);
    expect(PRES_CSS).toMatch(/\.mic-btn\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/);
    expect(PRES_CSS).toMatch(/\.mic-btn svg\s*\{[^}]*width:\s*18px/);
    expect(PRES_CSS).toMatch(/\.input-wrap\s*\{[^}]*border-radius:\s*7px/);
    expect(PRES_CSS).toMatch(/\.input-wrap\s*\{[^}]*padding:\s*0 8px/);
    expect(PRES_CSS).toMatch(/\.wy-view-chat \.input-wrap:focus-within\s*\{[^}]*box-shadow:\s*0 0 0 2px var\(--wy-accent\)/);
    expect(PRES_CSS).toMatch(/\.wy-view-chat \.input-wrap\s*\{[^}]*border-radius:\s*16px/);
    expect(PRES_CSS).toMatch(/\.wy-view-chat \.input\s*\{[^}]*min-height:\s*50px/);
    expect(PRES_CSS).toMatch(/\.wy-view-chat \.input-bar\.has-draft \.send-btn\s*\{[^}]*background:\s*var\(--wy-accent\)/);
    expect(PRES_CSS).toMatch(/\.wy-view-chat \.send-btn:focus-visible[^}]*outline:\s*2px solid var\(--wy-accent\)/);
    expect(PRES_CSS).toMatch(/\.input-wrap \.input:focus-visible\s*\{[^}]*outline:\s*none[^}]*box-shadow:\s*none/);
    expect(PRES_CSS).toMatch(/\.input\s*\{[^}]*height:\s*46px/);
    expect(PRES_CSS).toMatch(/\.input\s*\{[^}]*max-height:\s*240px/);
    expect(PRES_CSS).toMatch(/\.input\s*\{[^}]*font-size:\s*14px/);
    expect(PRES_CSS).toMatch(/\.attach-btn svg, \.emoji-btn svg\s*\{[^}]*width:\s*18px/);
    expect(PRES_CSS).toMatch(/\.send-btn svg\s*\{[^}]*width:\s*18px/);
    expect(PRES_CSS).toMatch(/\.composer-zone \.wy-powered\s*\{[^}]*font-size:\s*12px/);
  });

  it('renders exactly one footer under the composer', () => {
    const el = chatDom();
    expect(el.querySelectorAll('.composer-zone .wy-footer').length).toBe(1);
    expect(el.querySelectorAll('.wy-footer').length).toBe(1);
  });
});

describe('remaining source surfaces', () => {
  it('locks the intentional 420×680 product canvas override without scaling components', () => {
    expect(PRES_CSS).toMatch(/width:\s*420px/);
    expect(PRES_CSS).toMatch(/height:\s*680px/);
    expect(PRES_CSS).toContain('max-width: calc(100vw - 24px)');
    expect(PRES_CSS).toContain('max-height: calc(100dvh - 118px)');
  });

  it('keeps articles plain and article feedback source-shaped', () => {
    const R = renderer();
    const list = R.kbHtml({ state: 'list', rtl: true, articles: [{ slug: 'a', title: 'مقاله' }], categories: [] });
    expect(list).toContain('kb-article-title');
    expect(list).not.toContain('kb-search');
    expect(list).not.toContain('kb-empty-icon');
    const detail = R.kbHtml({ state: 'article', rtl: true, article: { title: 'مقاله', contentHtml: '<p>متن</p>' }, feedback: { enabled: true, rating: 'down' } });
    expect(detail).toContain('data-kb-rate="up"');
    expect(detail).toContain('data-kb-rate="down"');
    expect(detail).toContain('kb-feedback-cta');
    expect(PRES_CSS).toMatch(/\.kb-feedback\s*\{[^}]*border-top:\s*1px solid/);
  });

  it('renders pre-chat without decorative field icons or privacy chrome', () => {
    const R = renderer();
    const identity = { isAsked: () => true, isRequired: (key: string) => key === 'name' };
    const html = R.prechatFormHtml(identity, {}, 'fa');
    expect(html).not.toContain('prechat-icon');
    expect(html).not.toContain('prechat-privacy');
    expect(html).toContain('dir="ltr"');
    expect(PRES_CSS).toMatch(/\.prechat-input\s*\{[^}]*height:\s*40px[^}]*padding:\s*0 12px/);
  });
});

describe('workspace appearance settings surface', () => {
  const PAGE = readFileSync('src/pages/app/WidgetPage.tsx', 'utf8');
  it('no longer exposes fixed-template visual settings', () => {
    for (const key of [
      'launcher_text', 'secondary_color',
      'fab_icon_color', 'fab_animation',
      // The launcher shadow is derived from the primary colour, never configured.
      'shadow_color',
    ]) {
      expect(PAGE).not.toContain(key);
    }
  });
  it('keeps the settings that stay workspace-owned', () => {
    for (const key of [
      'primary_color', 'position', 'welcome_message', 'show_logo', 'placeholder_text',
      // Launcher identity: bubble text, size and icon are operator-owned;
      // its shape too since the launcher styles (issue #340: the pill, the
      // kit's square; LauncherStylePicker).
      'fab_label', 'fab_scale', 'fab_icon', 'fab_shape',
    ]) {
      expect(PAGE).toContain(key);
    }
  });
});
