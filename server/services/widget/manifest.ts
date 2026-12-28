/**
 * Widget Manifest Reader
 *
 * Resolves the widget asset manifest produced by `scripts/widget-hash.js`.
 *
 * Strategy (in order):
 *   1. Local filesystem search — works for single-container / dev setups where
 *      the backend can see the build output directly.
 *   2. HTTP fetch from a configured asset base URL — required for split
 *      frontend/backend deployments (e.g. Coolify multi-domain) where the
 *      Express backend cannot read the nginx container's filesystem.
 *
 * Both results are cached for CACHE_TTL_MS. HTTP fetch results refresh
 * lazily; if the fetch fails we keep serving the previous good manifest
 * instead of regressing to fallback values.
 *
 * The fallback (when nothing is reachable) returns the unhashed asset names
 * with a `loaderVersion` of `'unresolved'`. We deliberately do NOT use the
 * old `'dev'` literal — that masked the configuration error in production.
 */
import { createHash } from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { resolve, join } from 'path';
import { visitorLanguage } from '../../../shared/visitorLanguages.js';

export interface WidgetManifest {
  'runtime.js'?: string;
  'runtime.css'?: string;
  'runtime-chat.js'?: string;
  'runtime-kb.js'?: string;
  // The renderer features (loaded only by a template that declares some).
  'runtime-ext.js'?: string;
  // The late features (loaded after the first paint, only by a template
  // whose renderer has extras).
  'runtime-late.js'?: string;
  // The emoji picker's search keywords (loaded on the search's first use,
  // only by a template whose renderer declares features).
  'runtime-emoji.js'?: string;
  // The launcher styles (loaded by the loader only for a workspace wearing one).
  'runtime-fab.css'?: string;
  // The home screen's cards (loaded by Core only for a workspace with some).
  'runtime-home.js'?: string;
  'runtime-home.css'?: string;
  // The place in the queue, for a template without Core features (its option on).
  'runtime-queue.js'?: string;
  // The visitor's language selector (only while there is something to choose).
  'runtime-lang.js'?: string;
  'runtime-lang.css'?: string;
  // The workspace's own forms (only where one is asked).
  'runtime-form.js'?: string;
  'runtime-form.css'?: string;
  'runtime-flow.js'?: string;
  'runtime-flow.css'?: string;
  'runtime-shop.js'?: string;
  'runtime-shop.css'?: string;
  'runtime-ticket.js'?: string;
  'runtime-ticket.css'?: string;
  // What a visitor can do with their chat (docs/visitor-widget/P6.md): the
  // menu, the separate window and the tabs beside it, the printout.
  'runtime-menu.js'?: string;
  'runtime-menu.css'?: string;
  'runtime-window.js'?: string;
  'runtime-print.js'?: string;
  'runtime-print.css'?: string;
  // Core's parts, each only with its option (runtime.js corePart).
  'runtime-part-forms.js'?: string;
  'runtime-part-flows.js'?: string;
  'runtime-part-tickets.js'?: string;
  'runtime-part-shop.js'?: string;
  'runtime-part-controls.js'?: string;
  'runtime-part-lang.js'?: string;
  'runtime-part-home.js'?: string;
  'runtime-part-calls.js'?: string;
  'runtime-call.js'?: string;
  // The call center's calls offered in the chat, and a screen shown in a call
  // (the call widget's bootstrap names the second pair too).
  'runtime-calls.js'?: string;
  'runtime-calls.css'?: string;
  'runtime-share.js'?: string;
  'runtime-share.css'?: string;
  'runtime-rt-centrifugo.js'?: string;
  'runtime-rt-supabase.js'?: string;
  'runtime-rt-resolver.js'?: string;
  // The chat runtime in one language (scripts/build/runtimeLocales.mjs).
  'runtime-en.js'?: string;
  'runtime-fa.js'?: string;
  'runtime-tr.js'?: string;
  // The visitor languages (scripts/build/widgetLocales.mjs): the runtime of
  // a pack language (`runtime-de.js`), and every language on its own for a
  // switch in the page (`runtime-i18n-de.js`).
  [visitorLanguageAsset: `runtime-${string}.js`]: string | undefined;
  // Self-hosted vendor assets (Pass 1: LiveKit JS SDK).
  'vendor/livekit-client.umd.min.js'?: string;
  'loader.js'?: string;
  loaderVersion?: string;
  // Presentation layer. Template assets are DISCOVERED by the build
  // (`presentation-<id>.js` / `.css`), never enumerated here — adding a
  // template must not require a manifest edit.
  [presentationAsset: `presentation-${string}.js`]: string | undefined;
  [presentationStyle: `presentation-${string}.css`]: string | undefined;
}

/** Core (template-agnostic) widget assets. */
type WidgetCoreAssetKey =
  | 'runtime.js'
  | 'runtime.css'
  | 'runtime-chat.js'
  | 'runtime-kb.js'
  | 'runtime-ext.js'
  | 'runtime-late.js'
  | 'runtime-emoji.js'
  | 'runtime-fab.css'
  | 'runtime-home.js'
  | 'runtime-home.css'
  | 'runtime-queue.js'
  | 'runtime-lang.js'
  | 'runtime-lang.css'
  | 'runtime-form.js'
  | 'runtime-form.css'
  | 'runtime-flow.js'
  | 'runtime-flow.css'
  | 'runtime-shop.js'
  | 'runtime-shop.css'
  | 'runtime-ticket.js'
  | 'runtime-ticket.css'
  | 'runtime-menu.js'
  | 'runtime-menu.css'
  | 'runtime-window.js'
  | 'runtime-print.js'
  | 'runtime-print.css'
  | 'runtime-part-forms.js'
  | 'runtime-part-flows.js'
  | 'runtime-part-tickets.js'
  | 'runtime-part-shop.js'
  | 'runtime-part-controls.js'
  | 'runtime-part-lang.js'
  | 'runtime-part-home.js'
  | 'runtime-part-calls.js'
  | 'runtime-call.js'
  | 'runtime-calls.js'
  | 'runtime-calls.css'
  | 'runtime-share.js'
  | 'runtime-share.css'
  | 'runtime-rt-centrifugo.js'
  | 'runtime-rt-supabase.js'
  | 'runtime-rt-resolver.js'
  | 'smart-engine.js'
  | 'vendor/livekit-client.umd.min.js';

/**
 * Presentation assets follow a naming convention instead of a hard-coded
 * list. The convention IS the security whitelist: `isPresentationAsset()`
 * below rejects anything with a path separator, uppercase or unexpected
 * characters, so a caller can never coerce this into serving an arbitrary
 * file name.
 */
type WidgetPresentationAssetKey = `presentation-${string}.js` | `presentation-${string}.css`;

type WidgetAssetKey = WidgetCoreAssetKey | WidgetPresentationAssetKey;

const PRESENTATION_ASSET_RE = /^presentation-[a-z0-9-]+\.(js|css)$/;

export function isPresentationAsset(name: string): name is WidgetPresentationAssetKey {
  return PRESENTATION_ASSET_RE.test(name);
}


let cachedManifest: WidgetManifest | null = null;
let lastReadTime = 0;
let lastSource: string = 'unresolved';
// Task 5 — very short TTL so a fresh deploy converges within a couple of
// seconds without a restart of this process. The
// remote fetch is conditional (If-None-Match) so a 304 response is cheap
// — we trade a few extra HEAD-equivalent round trips for near-zero
// staleness after Cloudflare cache purges.
const CACHE_TTL_MS = 2_000;

// ETag bookkeeping for remote manifest revalidation. Persists across
// fetches so we can short-circuit with `If-None-Match`.
let lastRemoteEtag: string | null = null;
let lastRemoteUrl: string | null = null;
let lastRemoteFetchAt = 0;
let lastRemoteStatus: 'ok' | 'not_modified' | 'failed' | 'unset' = 'unset';

const MANIFEST_PATHS = [
  resolve(process.cwd(), 'dist', 'widget', 'widget-manifest.json'),
  resolve(process.cwd(), '..', 'dist', 'widget', 'widget-manifest.json'),
  '/usr/share/nginx/html/widget/widget-manifest.json',
  '/app/dist/widget/widget-manifest.json',
];

const WIDGET_DIR_PATHS = [
  resolve(process.cwd(), 'public', 'widget'),
  resolve(process.cwd(), '..', 'public', 'widget'),
  resolve(process.cwd(), 'dist', 'widget'),
  resolve(process.cwd(), '..', 'dist', 'widget'),
  '/usr/share/nginx/html/widget',
  '/app/public/widget',
  '/app/dist/widget',
];

const VERSION_FILES = ['loader.js', 'runtime.js', 'runtime.css', 'runtime-chat.js', 'runtime-kb.js'] as const;
const FALLBACK_VERSION = 'unresolved';

function computeFallbackVersion(): string {
  for (const dir of WIDGET_DIR_PATHS) {
    try {
      const availableFiles = VERSION_FILES.filter((file) => existsSync(join(dir, file)));
      if (!availableFiles.length) continue;

      const hash = createHash('md5');
      for (const file of availableFiles) {
        hash.update(file);
        hash.update(readFileSync(join(dir, file)));
      }

      return hash.digest('hex').slice(0, 12);
    } catch {
      // ignore
    }
  }

  return FALLBACK_VERSION;
}

function readLocalManifest(): { manifest: WidgetManifest; source: string } | null {
  for (const p of MANIFEST_PATHS) {
    if (!existsSync(p)) continue;
    try {
      const raw = readFileSync(p, 'utf-8');
      const parsed = JSON.parse(raw) as WidgetManifest;
      parsed.loaderVersion ||= computeFallbackVersion();
      return { manifest: parsed, source: `fs:${p}` };
    } catch (err) {
      console.warn(`[widget-manifest] Failed to parse ${p}:`, err);
    }
  }
  return null;
}

function getRemoteManifestUrl(): string | null {
  const explicit = process.env.WIDGET_MANIFEST_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, '');

  const assetBase = process.env.WIDGET_ASSET_BASE_URL?.trim()
    || process.env.PUBLIC_WIDGET_BASE_URL?.trim()
    || process.env.PUBLIC_BASE_URL?.trim();

  if (!assetBase) return null;
  return `${assetBase.replace(/\/$/, '')}/widget/widget-manifest.json`;
}

let inflightRemoteFetch: Promise<WidgetManifest | null> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Single attempt — no retry logic here, that lives in fetchRemoteManifest. */
async function attemptRemoteFetch(url: string): Promise<{ ok: true; manifest: WidgetManifest | null } | { ok: false }> {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 4000);
  try {
    // Conditional GET when we already have an ETag — saves bandwidth and
    // proves freshness without re-parsing JSON. URL changes invalidate
    // the prior etag (different deployments may live behind different
    // hosts).
    const headers: Record<string, string> = {};
    if (lastRemoteEtag && lastRemoteUrl === url) {
      headers['If-None-Match'] = lastRemoteEtag;
    }
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { ...headers, 'Cache-Control': 'no-cache' },
    });
    lastRemoteUrl = url;
    lastRemoteFetchAt = Date.now();

    // 304 — manifest unchanged. Keep the existing cachedManifest as-is.
    if (res.status === 304 && cachedManifest) {
      lastRemoteStatus = 'not_modified';
      return { ok: true, manifest: cachedManifest };
    }
    if (!res.ok) {
      console.warn(`[widget-manifest] Remote fetch ${url} returned ${res.status}`);
      // 5xx / 429 are transient (frontend mid-deploy, briefly overloaded) —
      // worth a retry. 4xx (other than 429) won't be fixed by retrying.
      if (res.status >= 500 || res.status === 429) return { ok: false };
      lastRemoteStatus = 'failed';
      return { ok: true, manifest: null };
    }
    const etag = res.headers.get('etag');
    if (etag) lastRemoteEtag = etag;
    const body = (await res.json()) as WidgetManifest;
    if (!body || typeof body !== 'object') {
      lastRemoteStatus = 'failed';
      return { ok: true, manifest: null };
    }
    body.loaderVersion ||= FALLBACK_VERSION;
    lastRemoteStatus = 'ok';
    console.log(
      `[widget-manifest] Loaded from remote ${url}` +
        ` (loaderVersion=${body.loaderVersion}, etag=${etag || 'none'})`,
    );
    return { ok: true, manifest: body };
  } catch {
    // Network error / abort (timeout) — transient, worth a retry.
    return { ok: false };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchRemoteManifest(): Promise<WidgetManifest | null> {
  const url = getRemoteManifestUrl();
  if (!url) return null;

  if (inflightRemoteFetch) return inflightRemoteFetch;

  inflightRemoteFetch = (async () => {
    try {
      // A single network blip (frontend mid-deploy, brief DNS/proxy hiccup
      // between the two Coolify services) used to fall straight through to
      // the unhashed fallback for every request until the NEXT one
      // happened to land after the TTL. A couple of quick retries absorb
      // that without ever surfacing to a visitor request — this all runs
      // in the background regardless (callers never await it directly).
      const backoffMs = [300, 800];
      for (let attempt = 0; ; attempt++) {
        const result = await attemptRemoteFetch(url);
        if (result.ok) return result.manifest;
        if (attempt >= backoffMs.length) {
          lastRemoteStatus = 'failed';
          console.warn(`[widget-manifest] Remote fetch failed after ${attempt + 1} attempts (timeout/network error)`);
          return null;
        }
        await sleep(backoffMs[attempt]);
      }
    } finally {
      inflightRemoteFetch = null;
    }
  })();

  return inflightRemoteFetch;
}

function fallbackManifest(): WidgetManifest {
  return {
    'runtime.js': 'runtime.js',
    'runtime.css': 'runtime.css',
    'runtime-chat.js': 'runtime-chat.js',
    'runtime-kb.js': 'runtime-kb.js',
    'runtime-ext.js': 'runtime-ext.js',
    'runtime-late.js': 'runtime-late.js',
    'runtime-emoji.js': 'runtime-emoji.js',
    'runtime-fab.css': 'runtime-fab.css',
    'runtime-home.js': 'runtime-home.js',
    'runtime-home.css': 'runtime-home.css',
    'runtime-queue.js': 'runtime-queue.js',
    'runtime-lang.js': 'runtime-lang.js',
    'runtime-lang.css': 'runtime-lang.css',
    'runtime-form.js': 'runtime-form.js',
    'runtime-form.css': 'runtime-form.css',
    'runtime-flow.js': 'runtime-flow.js',
    'runtime-flow.css': 'runtime-flow.css',
    'runtime-shop.js': 'runtime-shop.js',
    'runtime-shop.css': 'runtime-shop.css',
    'runtime-ticket.js': 'runtime-ticket.js',
    'runtime-ticket.css': 'runtime-ticket.css',
    'runtime-menu.js': 'runtime-menu.js',
    'runtime-menu.css': 'runtime-menu.css',
    'runtime-window.js': 'runtime-window.js',
    'runtime-print.js': 'runtime-print.js',
    'runtime-print.css': 'runtime-print.css',
    'runtime-part-forms.js': 'runtime-part-forms.js',
    'runtime-part-flows.js': 'runtime-part-flows.js',
    'runtime-part-tickets.js': 'runtime-part-tickets.js',
    'runtime-part-shop.js': 'runtime-part-shop.js',
    'runtime-part-controls.js': 'runtime-part-controls.js',
    'runtime-part-lang.js': 'runtime-part-lang.js',
    'runtime-part-home.js': 'runtime-part-home.js',
    'runtime-part-calls.js': 'runtime-part-calls.js',
    'runtime-call.js': 'runtime-call.js',
    'runtime-calls.js': 'runtime-calls.js',
    'runtime-calls.css': 'runtime-calls.css',
    'runtime-share.js': 'runtime-share.js',
    'runtime-share.css': 'runtime-share.css',
    'runtime-rt-centrifugo.js': 'runtime-rt-centrifugo.js',
    'runtime-rt-supabase.js': 'runtime-rt-supabase.js',
    'runtime-rt-resolver.js': 'runtime-rt-resolver.js',
    // Fallback (dev / pre-build) — served from public/widget/vendor/ as-is.
    'vendor/livekit-client.umd.min.js': 'vendor/livekit-client.umd.min.js',
    'loader.js': 'loader.js',
    loaderVersion: computeFallbackVersion(),
  };
}

function syncLoadManifest(): WidgetManifest {
  const now = Date.now();
  if (cachedManifest && now - lastReadTime < CACHE_TTL_MS) {
    return cachedManifest;
  }

  const local = readLocalManifest();
  if (local) {
    cachedManifest = local.manifest;
    lastSource = local.source;
    lastReadTime = now;
    console.log(`[widget-manifest] Loaded from ${local.source} (loaderVersion=${cachedManifest.loaderVersion})`);
    // Kick a remote refresh in the background so we converge on the canonical
    // frontend-served manifest if local FS is stale.
    void fetchRemoteManifest().then((remote) => {
      if (remote) {
        cachedManifest = remote;
        lastSource = `remote:${getRemoteManifestUrl()}`;
        lastReadTime = Date.now();
      }
    });
    return cachedManifest;
  }

  // No local manifest — kick a remote fetch and serve a fallback for THIS
  // request. Subsequent requests will pick up the remote value.
  void fetchRemoteManifest().then((remote) => {
    if (remote) {
      cachedManifest = remote;
      lastSource = `remote:${getRemoteManifestUrl()}`;
      lastReadTime = Date.now();
    }
  });

  if (!cachedManifest) {
    cachedManifest = fallbackManifest();
    lastSource = 'fallback';
    lastReadTime = now;
    if (cachedManifest.loaderVersion === FALLBACK_VERSION) {
      console.warn(
        '[widget-manifest] No manifest reachable. Set WIDGET_MANIFEST_URL ' +
          'or WIDGET_ASSET_BASE_URL on the backend so it can fetch the ' +
          'frontend-built widget-manifest.json. Serving unhashed assets.',
      );
    }
  }

  return cachedManifest;
}

export function getWidgetAssetName(logical: WidgetAssetKey): string {
  // Security: presentation keys are dynamic (template ids come from
  // configuration), so validate the shape before it can reach a URL.
  if (logical.startsWith('presentation-') && !isPresentationAsset(logical)) {
    throw new Error(`[widget-manifest] invalid presentation asset key: ${logical}`);
  }
  const manifest = syncLoadManifest();
  return manifest[logical] || logical;
}

/**
 * Existence-aware resolver for OPTIONAL assets (e.g. a template's font
 * stylesheet). Unlike `getWidgetAssetName()`, this never falls back to the
 * logical file name: if the manifest has no entry AND no such file exists in
 * any known widget directory, it returns `null` so callers can omit the URL
 * entirely instead of pointing the browser at a 404.
 */
export function getOptionalWidgetAssetName(logical: WidgetAssetKey): string | null {
  if (logical.startsWith('presentation-') && !isPresentationAsset(logical)) return null;
  const manifest = syncLoadManifest();
  const hashed = manifest[logical];
  if (hashed) return hashed;
  for (const dir of WIDGET_DIR_PATHS) {
    try {
      if (existsSync(join(dir, logical))) return logical;
    } catch { /* unreadable dir — keep looking */ }
  }
  return null;
}



export function getLoaderVersion(): string {
  const manifest = syncLoadManifest();
  return manifest.loaderVersion || FALLBACK_VERSION;
}

/**
 * The content-hash test of nginx.conf.template's immutable /widget/ location
 * (`location ~* "^/widget/.*\.[a-f0-9]{8}\.(?:js|css|woff2)$"`, case-
 * insensitive). Keep the two identical: "this URL carries no query" must mean
 * exactly "nginx and the CDN keep it a year".
 */
const CONTENT_HASHED_RE = /\.[a-f0-9]{8}\.(?:js|css|woff2)$/i;

/** True for a build-hashed widget file name (`runtime.3051edd1.js`). */
export function isContentHashedAssetName(name: string): boolean {
  return CONTENT_HASHED_RE.test(name);
}

/**
 * The URL of a widget asset under `<assetBase>/widget/`.
 *
 * A content-hashed name is its own version: it gets no query, so a browser
 * and every CDN PoP keep one copy per content (shared with the call widget
 * and the operator preview, which name the same files), and a deploy that
 * changes only loader.js re-downloads nothing. An unhashed name — the
 * fallback manifest of a backend that cannot see the build — keeps
 * `?v=<loaderVersion>` exactly as before, because nginx serves those no-store
 * and the buster is what moves a cached copy.
 *
 * Pure: the caller passes the version. Null for a missing base or name, as
 * the old inline ternaries were.
 */
export function widgetAssetUrl(assetBase: string | null | undefined, name: string | null | undefined, version: string): string | null {
  if (!assetBase || !name) return null;
  const url = `${assetBase}/widget/${name}`;
  return isContentHashedAssetName(name) ? url : `${url}?v=${encodeURIComponent(version)}`;
}

/**
 * The languages runtime.js has a dictionary block for (`// @locale <id>`);
 * the build ships runtime-<id>.js for each (scripts/build/runtimeLocales.mjs).
 * src/test/widget/runtimeLocales.test.ts keeps the two lists equal.
 */
export const RUNTIME_LOCALES = ['en', 'fa', 'tr'] as const;
export type RuntimeLocale = (typeof RUNTIME_LOCALES)[number];

/**
 * The dictionary a widget speaks, as runtime.js picks it from the /config
 * body it gets: `widgetLanguage` unless 'auto', else `locale`, else 'en'
 * (init's resolvedLocale); then that language, its base ('fa' of 'fa-IR'),
 * or English (I18n.t). The runtime never changes it afterwards.
 */
export function runtimeDictLocale(widgetLanguage: unknown, locale: unknown): RuntimeLocale {
  const wl = typeof widgetLanguage === 'string' && widgetLanguage && widgetLanguage !== 'auto' ? widgetLanguage : '';
  const raw = wl || (typeof locale === 'string' && locale ? locale : '') || 'en';
  const has = (l: string): l is RuntimeLocale => (RUNTIME_LOCALES as readonly string[]).includes(l);
  if (has(raw)) return raw;
  const base = raw.toLowerCase().split('-')[0];
  return has(base) ? base : 'en';
}

/**
 * The runtime file for a widget speaking `locale`, in `manifest`: the
 * build's runtime-<locale>.js when the manifest names a content-hashed one
 * (a build from before has none, and its static host has no such file),
 * else runtime.js, the full one, exactly as before.
 */
export function runtimeAssetNameFor(manifest: WidgetManifest, locale: RuntimeLocale): string {
  const inLocale = manifest[`runtime-${locale}.js`];
  if (inLocale && isContentHashedAssetName(inLocale)) return inLocale;
  return manifest['runtime.js'] || 'runtime.js';
}

/** runtimeAssetNameFor over the manifest this backend serves. */
export function getRuntimeAssetName(locale: RuntimeLocale): string {
  return runtimeAssetNameFor(syncLoadManifest(), locale);
}

/**
 * The build's files of a visitor language (shared/visitorLanguages.ts), each
 * by its content-hashed name or null: `runtime`, the chat runtime in it, and
 * `pack`, the language on its own. Null for an id the registry has not. An
 * unhashed build (a dev server, an unreachable manifest) has neither: its
 * full runtime.js speaks the built-in languages only.
 */
export function visitorLanguageAssets(id: string): { runtime: string | null; pack: string | null } | null {
  const language = visitorLanguage(id);
  if (!language) return null;
  const manifest = syncLoadManifest();
  const hashed = (name: string | undefined) => (name && isContentHashedAssetName(name) ? name : null);
  return {
    runtime: hashed(manifest[`runtime-${language.file}.js`]),
    pack: hashed(manifest[`runtime-i18n-${language.file}.js`]),
  };
}

/**
 * Marks the manifest old: the next read fetches it anew, unconditionally.
 * The last good one stays in place until then. It is one copy for every
 * workspace, and dropping it would put all their widgets on the unhashed
 * fallback, without skin or fonts, for the length of a fetch.
 */
export function invalidateManifestCache(): void {
  lastReadTime = 0;
  lastRemoteEtag = null;
  lastRemoteStatus = 'unset';
}

export function getManifestDiagnostics() {
  const manifest = syncLoadManifest();
  return {
    source: lastSource,
    loaderVersion: manifest.loaderVersion,
    runtimeJs: manifest['runtime.js'],
    runtimeCss: manifest['runtime.css'],
    runtimeChatJs: manifest['runtime-chat.js'],
    runtimeKbJs: manifest['runtime-kb.js'],
    runtimeCallJs: manifest['runtime-call.js'],
    livekitSdk: manifest['vendor/livekit-client.umd.min.js'] || null,
    cachedAt: lastReadTime ? new Date(lastReadTime).toISOString() : null,
    remoteUrl: getRemoteManifestUrl(),
    remoteStatus: lastRemoteStatus,
    remoteEtag: lastRemoteEtag,
    remoteLastFetchAt: lastRemoteFetchAt ? new Date(lastRemoteFetchAt).toISOString() : null,
    cacheTtlMs: CACHE_TTL_MS,
    isFallback: lastSource === 'fallback',
  };
}
