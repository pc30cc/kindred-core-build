/**
 * The older Windows app (`windows/`, Electron) under this suite's vitest.
 *
 * It is a project of its own (its `@/` is `windows/src/renderer/src`, and its
 * packages are not installed here), so a test names the modules it needs and
 * gets them bundled as one: they share the app's stores, as in the running
 * app. React comes from this project; `zustand` is the few lines the stores
 * use of it; any other package is what the test hands in, else components
 * that draw nothing. Everything the app asks for leaves the page through
 * `window.webyar`, so that is where a test answers for the main process and
 * the server.
 */
import { execFileSync } from 'node:child_process';
import { createRequire, isBuiltin } from 'node:module';
import { resolve } from 'node:path';
import * as React from 'react';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as ReactDom from 'react-dom';
import { vi } from 'vitest';

// The first test of a file waits for its bundle.
vi.setConfig({ testTimeout: 120_000 });

type Packages = Record<string, unknown>;

const ROOT = process.cwd();
const nodeRequire = createRequire(import.meta.url);
const cache = new Map<string, string>();

// esbuild will not run inside jsdom: it bundles in a process of its own.
const BUNDLE = `
const [root, entry, platform] = process.argv.slice(1);
const out = require('esbuild').buildSync({
  absWorkingDir: root,
  stdin: { contents: entry, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'cjs', platform, target: 'es2022', jsx: 'automatic',
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  alias: { '@': root + '/windows/src/renderer/src' },
  packages: 'external', define: { __dirname: JSON.stringify(root + '/windows/out/main') },
  logLevel: 'error',
});
process.stdout.write(out.outputFiles[0].text);
`;

function bundle(modules: Record<string, string>, platform: 'browser' | 'node'): string {
  const entry = Object.entries(modules)
    .map(([name, path]) => `export * as ${name} from ${JSON.stringify(`./windows/src/${path}`)};`)
    .join('\n');
  const key = `${platform}:${entry}`;
  if (!cache.has(key)) {
    cache.set(key, execFileSync(process.execPath, ['-e', BUNDLE, ROOT, entry, platform], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  }
  return cache.get(key)!;
}

type SetState = (partial: unknown) => void;

/** `create` as the app's stores call it: a hook with an optional selector, plus getState/setState/subscribe. */
function create(init?: (set: SetState, get: () => object) => object) {
  if (!init) return create;
  let state: object = {};
  const listeners = new Set<() => void>();
  const getState = () => state;
  const setState: SetState = (partial) => {
    const next = typeof partial === 'function' ? (partial as (s: object) => object)(state) : (partial as object);
    if (Object.is(next, state)) return;
    state = { ...state, ...next };
    listeners.forEach((l) => l());
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  state = init(setState, getState);
  const useStore = (selector: (s: object) => unknown = (s) => s) => React.useSyncExternalStore(subscribe, () => selector(state));
  return Object.assign(useStore, { getState, setState, subscribe });
}

/** A package the test does not care about: every name in it is a component that draws nothing. */
const blank = () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? undefined : () => null) });

/**
 * Loads `modules` (name -> path under `windows/src`) afresh: every call has
 * stores and module state of its own.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the app's own types are not part of this project
export function loadWindowsApp(modules: Record<string, string>, packages: Packages = {}, platform: 'browser' | 'node' = 'browser'): Record<string, any> {
  const known: Packages = { react: React, 'react/jsx-runtime': ReactJsxRuntime, 'react-dom': ReactDom, zustand: { create }, ...packages };
  const module = { exports: {} };
  const load = (name: string) => {
    if (name in known) return known[name];
    if (platform === 'node' && isBuiltin(name)) return nodeRequire(name);
    return (known[name] = blank());
  };
  new Function('module', 'exports', 'require', bundle(modules, platform))(module, module.exports, load);
  return module.exports as Record<string, never>;
}

export interface WindowsRequest {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  timeoutMs?: number;
}
export type WindowsAnswer = { ok: true; status: number; data: unknown } | { ok: false; kind: string; status?: number; message?: string; body?: unknown };

export const answer = (data: unknown = null): WindowsAnswer => ({ ok: true, status: 200, data });
export const offline: WindowsAnswer = { ok: false, kind: 'transport' };
export const refusal = (status: number, error?: string): WindowsAnswer => ({ ok: false, kind: 'server', status, message: error, body: { error } });

/** Puts the preload's `window.webyar` on the page; `respond` answers each request, and all of them are recorded. */
export function installWebyar(respond: (req: WindowsRequest) => WindowsAnswer | Promise<WindowsAnswer>) {
  const requests: WindowsRequest[] = [];
  const bridge = {
    api: {
      request: async (req: WindowsRequest) => {
        requests.push(req);
        return respond(req);
      },
      hasToken: async () => true,
      refreshOrigin: async () => undefined,
      discardSession: async () => undefined,
      logout: async () => answer(),
    },
    app: { isFocused: async () => true, notify: async () => undefined },
  };
  (window as unknown as { webyar: typeof bridge }).webyar = bridge;
  return { requests, bridge, sent: (method: string, path: string | RegExp) => requests.filter((r) => r.method === method && (typeof path === 'string' ? r.path === path : path.test(r.path))) };
}
