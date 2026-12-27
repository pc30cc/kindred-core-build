/**
 * /api/content-translations as the panel meets it, in memory: the rules of
 * server/services/contentTranslation/edit.ts a screen depends on (versions,
 * originals that changed, whole items), and an AI that answers "<language>: …".
 * The real routes are tested in src/test/integration/contentTranslation*.pg.test.ts
 * and with this panel in e2e/contentTranslationFullStack.spec.ts.
 */
import { vi } from 'vitest';
import { factsChanged } from '../../../server/services/contentTranslation/facts';
import {
  contentFallsBackWhenOutdated, contentKindInfo, contentTranslationStatus,
  type ContentTextKey, type ContentTextView, type ContentTranslationEstimate, type ContentTranslationResult, type ContentTranslationsOverview,
} from '../../../shared/contentTranslation';

export interface Original { kind: string; item?: string; field: string; source: string; max?: number; label?: string; own?: Record<string, string>; language?: string; format?: ContentTextView['format'] }
interface Row { id: string; revision: number; draft: string | null; state: 'generated' | 'reviewed' | null; draftOf: string | null; origin: 'manual' | 'ai'; live: string | null; liveOf: string | null }
export interface Call { method: string; path: string; body: Record<string, unknown> }

const hash = (source: string) => `h:${source}`;

export function contentServer(originals: Original[], setup: Partial<Pick<ContentTranslationsOverview, 'ready' | 'allowed' | 'ai' | 'languages' | 'source_language'>> & { canPublish?: boolean; onSale?: boolean } = {}) {
  const state = {
    originals, ready: true, allowed: true, ai: true, languages: ['en', 'de', 'fr'], source_language: 'en' as string | null, canPublish: true,
    /** Some plan that can be bought has translations. */
    onSale: true, ...setup,
    rows: new Map<string, Row>(),
    calls: [] as Call[],
    /** The next answers of a route instead of its own, by "METHOD /path". */
    answers: new Map<string, Array<{ status: number; body: unknown } | 'offline'>>(),
    cost: { amount: 0.02, currency: 'USD' } as ContentTranslationEstimate['cost'],
    /** How an AI turn ends for a text, by its field. */
    ai_results: new Map<string, Array<Pick<ContentTranslationResult, 'status' | 'error'>>>(),
    paid: [] as string[],
    page: 100,
  };
  let ids = 0;
  const rowKey = (key: ContentTextKey, language: string) => [key.kind, key.item_id, key.field, language].join('|');
  const keyOf = (one: Original): ContentTextKey => ({ kind: one.kind, item_id: one.item ?? '', field: one.field });
  const find = (key: ContentTextKey) => state.originals.find((one) => one.kind === key.kind && (one.item ?? '') === key.item_id && one.field === key.field);

  function view(one: Original, language: string, whole = true): ContentTextView {
    const row = state.rows.get(rowKey(keyOf(one), language));
    const now = hash(one.source);
    const max = one.max ?? 200;
    const status = contentTranslationStatus({
      row: row ? { draft_text: row.draft, draft_state: row.state, draft_source_hash: row.draftOf, published_text: row.live, published_source_hash: row.liveOf } : null,
      sourceHash: now, language, sourceLanguage: one.language ?? state.source_language, own: !!one.own?.[language],
    });
    return {
      ...keyOf(one), format: one.format ?? 'text', max, label: { key: one.label ?? 'contentTranslation.fields.welcome' }, screen: 'widget?tab=appearance',
      source: one.format === 'html' && !whole ? null : one.source, source_hash: now, source_language: one.language ?? state.source_language,
      own: one.own?.[language] ?? null, status, id: row?.id ?? null, revision: row?.revision ?? 0,
      draft: row?.draft != null ? { text: row.draft, state: row.state!, origin: row.origin, outdated: row.draftOf !== now, too_long: row.draft.length > max } : null,
      published: row?.live != null ? { text: row.live, origin: row.origin, at: '2026-12-26T00:00:00Z', outdated: row.liveOf !== now, served: row.liveOf === now || !(contentFallsBackWhenOutdated(one.kind, one.field) || factsChanged(one.source, row.live, language)) } : null,
    };
  }
  function write(key: ContentTextKey, language: string, change: Partial<Row>): Row {
    const was = state.rows.get(rowKey(key, language)) ?? { id: `row-${++ids}`, revision: 0, draft: null, state: null, draftOf: null, origin: 'manual' as const, live: null, liveOf: null };
    const row = { ...was, ...change, revision: was.revision + 1 };
    state.rows.set(rowKey(key, language), row);
    return row;
  }
  const refuse = (status: number, code: string, text?: ContentTextView) => ({ status, body: { error: code, code, ...(text ? { text } : {}) } });
  const ok = (body: unknown) => ({ status: 200, body });
  const byId = (id: string) => {
    const [key, row] = [...state.rows].find(([, one]) => one.id === id) ?? [];
    if (!key || !row) return null;
    const [kind, item_id, field, language] = key.split('|');
    return { key: { kind, item_id, field }, language, row };
  };

  function overview(): ContentTranslationsOverview {
    const kinds = [...new Set(state.originals.map((one) => one.kind))];
    return {
      ready: state.ready, allowed: state.allowed, ai: state.ai, languages: state.languages, source_language: state.source_language,
      kinds: kinds.map((id) => {
        const texts = state.originals.filter((one) => one.kind === id);
        const counts: ContentTranslationsOverview['kinds'][number]['counts'] = {};
        for (const language of state.languages) for (const one of texts) {
          const { status } = view(one, language);
          (counts[language] ??= {})[status] = (counts[language][status] ?? 0) + 1;
        }
        return { id, group: contentKindInfo(id)!.group, can_publish: state.canPublish, total: texts.length, counts };
      }),
    };
  }

  function answer(method: string, url: URL, body: Record<string, unknown>): { status: number; body: unknown } {
    const path = url.pathname.replace(/^\/api\/content-translations\/ws-1/, '');
    if (method === 'GET' && !path) return ok(overview());
    if (method === 'GET' && path === '/texts') {
      const { kind, language, item, status, q, after } = Object.fromEntries(url.searchParams);
      const all = state.originals.filter((one) => one.kind === kind && (!item || one.item === item)).map((one) => view(one, language, !!item))
        .filter((text) => (!status || text.status === status) && (!q || `${text.source} ${text.draft?.text} ${text.published?.text}`.includes(q)));
      const from = Number(after ?? 0);
      return ok({ texts: all.slice(from, from + state.page), next: from + state.page < all.length ? String(from + state.page) : null });
    }
    if (path === '/texts' && method === 'PUT') {
      const save = body as unknown as ContentTextKey & { language: string; text: string; source_hash: string; revision: number; publish?: boolean };
      const one = find(save)!;
      const now = view(one, save.language);
      if (now.own) return refuse(409, 'content_has_own_words', now);
      if (save.source_hash !== now.source_hash) return refuse(409, 'source_changed', now);
      if (save.revision !== now.revision) return refuse(409, 'translation_changed', now);
      write(save, save.language, save.publish
        ? { live: save.text, liveOf: save.source_hash, draft: null, state: null, draftOf: null, origin: 'manual' }
        : { draft: save.text, state: 'reviewed', draftOf: save.source_hash, origin: 'manual' });
      return ok({ text: view(one, save.language) });
    }
    if (path === '/texts' && method === 'DELETE') {
      const { key, language } = byId(String(body.id))!;
      write(key, language, { draft: null, state: null, draftOf: null });
      return ok({ text: view(find(key)!, language) });
    }
    if (path === '/review' || path === '/publish' || path === '/unpublish') {
      const named = (body.rows as Array<{ id: string; revision: number }>).map((one) => ({ ...one, now: byId(one.id)! }));
      for (const { revision, now } of named) if (now.row.revision !== revision) return refuse(409, 'translation_changed', view(find(now.key)!, now.language));
      for (const { now: { key, language, row } } of named) {
        write(key, language, path === '/review' ? { state: 'reviewed' }
          : path === '/publish' ? { live: row.draft, liveOf: row.draftOf, draft: null, state: null, draftOf: null }
            : { live: null, liveOf: null, draft: row.draft ?? row.live, state: row.state ?? 'reviewed', draftOf: row.draftOf ?? row.liveOf });
      }
      return ok({ done: named.length });
    }
    const takes = (one: Original, language: string, again: unknown) => {
      const { status } = view(one, language);
      return status === 'missing' || status === 'outdated' || (again === true && status !== 'own' && status !== 'original');
    };
    if (path === '/ai/estimate') {
      const ask = body as { languages: string[]; kinds?: string[]; texts?: ContentTextKey[]; again?: boolean };
      const texts = ask.texts ? ask.texts.map((key) => find(key)!) : state.originals.filter((one) => !ask.kinds || ask.kinds.includes(one.kind));
      return ok({ languages: Object.fromEntries(ask.languages.map((language) => {
        const taken = texts.filter((one) => takes(one, language, ask.again));
        return [language, { keys: taken.map(keyOf), characters: taken.reduce((n, one) => n + one.source.length, 0), paid_before: 0, skipped: 0, cost: state.cost }];
      })) });
    }
    if (path === '/ai/translate') {
      const press = body as { request_id: string; language: string; texts: ContentTextKey[]; again?: boolean; accept_consumption?: boolean };
      if (press.accept_consumption !== true) return refuse(400, 'consumption_not_accepted');
      const results = press.texts.map((key): ContentTranslationResult => {
        const one = find(key)!;
        const said = state.ai_results.get(key.field)?.shift();
        if (said) return { ...key, ...said };
        if (!takes(one, press.language, press.again)) return { ...key, status: 'kept', text: view(one, press.language) };
        state.paid.push(`${key.field}|${press.language}`);
        write(key, press.language, { draft: `${press.language}: ${one.source}`, state: 'generated', draftOf: hash(one.source), origin: 'ai' });
        return { ...key, status: 'draft', text: view(one, press.language) };
      });
      return ok({ results, stopped: null });
    }
    throw new Error(`${method} ${path}`);
  }

  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://panel.test');
    const method = (init.method ?? 'GET').toUpperCase();
    if (url.pathname === '/api/plans') return new Response(JSON.stringify({ plans: [{ entitlements: { content_translation: state.onSale } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (!url.pathname.startsWith('/api/content-translations/ws-1')) return new Response('{"error":"not_found"}', { status: 404 });
    const path = url.pathname.replace('/api/content-translations/ws-1', '') || '/';
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    state.calls.push({ method, path: path + url.search, body });
    const instead = state.answers.get(`${method} ${path}`)?.shift();
    if (instead === 'offline') throw new TypeError('Failed to fetch');
    const { status, body: said } = instead ?? answer(method, url, body);
    return new Response(JSON.stringify(said), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return Object.assign(state, { fetch, write, view: (key: ContentTextKey, language: string) => view(find(key)!, language), sent: (what: string) => state.calls.filter((one) => `${one.method} ${one.path}` === what).map((one) => one.body) });
}
export type ContentServer = ReturnType<typeof contentServer>;
