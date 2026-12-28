/**
 * The translation routes as the panel meets them (docs/visitor-widget/P2B.md
 * §4 to §6), behind `fetch`: each request is held or answered as the test
 * says, and every one is kept. The words are the panel's English ones.
 */
import en from '@/i18n/locales/en';
import type { ThreadTranslationSettings, TranslationView } from '../../../shared/messageTranslation';

export interface Call { method: string; path: string; body: Record<string, unknown> }
type Answer = { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;

export const settingsOf = (over: Partial<ThreadTranslationSettings> = {}): ThreadTranslationSettings => ({
  ready: true, enabled: true, visitor_language: 'de', visitor_language_source: 'detected', reading_language: 'tr', reading_language_chosen: true, ...over,
});

let ids = 0;
export const viewOf = (over: Partial<TranslationView> = {}): TranslationView => ({
  id: `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  direction: 'inbound', status: 'ready', source_language: 'de', target_language: 'tr', text: 'çeviri', original: null,
  corrected: false, skip_reason: null, error: null, attempt: 1, ...over,
});
export const outboundView = (original: string, over: Partial<TranslationView> = {}): TranslationView =>
  viewOf({ direction: 'outbound', source_language: 'tr', target_language: 'de', text: `[de] ${original}`, original, ...over });

export const refusal = (status: number, code: string) => ({ status, body: { error: code, code } });

export function fakeTranslationServer() {
  const calls: Call[] = [];
  /** By "METHOD /path" under /api/ai-agent/translation; `*` for a correction. */
  const routes: Record<string, (call: Call) => Answer> = {};
  const settings: Record<string, ThreadTranslationSettings> = {};
  const defaults: Record<string, (call: Call) => Answer> = {
    'GET /settings': (call) => ({ body: settings[String(call.body.conversation_id)] ?? settingsOf({ enabled: false }) }),
    'PUT /settings': (call) => {
      const id = String(call.body.conversation_id);
      const { enabled, visitor_language: language } = call.body as { enabled?: boolean; visitor_language?: string | null };
      settings[id] = {
        ...(settings[id] ?? settingsOf({ enabled: false })),
        ...(enabled !== undefined ? { enabled } : {}),
        ...(language ? { visitor_language: language, visitor_language_source: 'operator' as const } : {}),
        ...(language === null ? { visitor_language: 'de', visitor_language_source: 'detected' as const } : {}),
      };
      return { body: settings[id] };
    },
    'PUT /reading-language': (call) => ({
      body: { reading_language: call.body.language ?? 'en', reading_language_chosen: call.body.language !== null },
    }),
    'POST /messages': (call) => ({
      body: {
        results: (call.body.message_ids as string[]).map((id) => ({ message_id: id, translation: viewOf({ text: `[tr] ${id}` }) })),
        limited: false, stopped: null,
      },
    }),
    'POST /preview': (call) => ({ body: { translation: outboundView(String(call.body.text)) } }),
    'PATCH *': (call) => ({
      body: { translation: outboundView('written', { id: call.path.slice(1), text: String(call.body.text), corrected: true }), missing: [] },
    }),
  };

  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://panel.test');
    const method = init.method ?? 'GET';
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (/\/api\/workspaces\/[^/]+\/role$/.test(url.pathname)) return json(200, { role: 'agent' });
    if (/\/api\/plans\/workspace\/[^/]+\/effective$/.test(url.pathname)) return json(200, { modules: { ai_assistant: { value: true } }, features: { ai_message_translation: { value: true } } });
    const path = url.pathname.split('/api/ai-agent/translation')[1];
    if (!path) return json(404, { error: 'not_here' });
    const call: Call = { method, path, body: init.body ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams) };
    calls.push(call);
    const key = method === 'PATCH' ? 'PATCH *' : `${method} ${path}`;
    const answer = await (routes[key] ?? defaults[key])(call);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return json(answer.status ?? 200, answer.body);
  };
  return {
    fetch, calls, routes, settings,
    of: (key: string) => calls.filter((call) => `${call.method} ${call.path}` === key || (key === 'PATCH *' && call.method === 'PATCH')),
    reset: () => {
      calls.length = 0;
      for (const held of [routes, settings]) Object.keys(held).forEach((key) => { delete held[key]; });
    },
  };
}

/** An answer the test gives when it wants. */
export function held() {
  let give!: (answer: { status?: number; body: unknown }) => void;
  const answer = new Promise<{ status?: number; body: unknown }>((resolve) => { give = resolve; });
  return { answer, give };
}

/** The panel's English words, by key; the key itself where there are none. */
export function say(key: string, params: Record<string, string | number> = {}): string {
  let words: unknown = en;
  for (const part of key.split('.')) words = (words as Record<string, unknown> | undefined)?.[part];
  return typeof words === 'string'
    ? words.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => String(params[name] ?? '')).replace(/[\u2066-\u2069]/g, '')
    : key;
}
