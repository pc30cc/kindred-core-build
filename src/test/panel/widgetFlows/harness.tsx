/** The guided flows' screens over a server that keeps the contract of docs/visitor-widget/P3B.md §4.2 (the shared rules decide what is valid). */
import { beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { UnsavedChangesGate } from '@/features/unsaved/UnsavedChangesGate';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import type { FlowDetail, FlowRunView } from '@/lib/widget-flows-api';
import type { WidgetForm } from '@/lib/widget-forms-api';
import { cleanFlowDocument, flowImageKeys, validateFlow, type FlowDocument } from '../../../../shared/widgetFlows';

export const WS = '55555555-5555-4555-8555-555555555555';
export const W1 = '11111111-1111-4111-8111-111111111111';
export const FORM = '33333333-3333-4333-8333-333333333333';
export const SALES = '44444444-4444-4444-8444-444444444444';
export const HELP = '66666666-6666-4666-8666-666666666666';

interface Stored { id: string; name: string; draft: FlowDocument; draft_version: number; live_revision: number | null; paused: boolean; revisions: FlowDocument[] }
export interface FakeServer {
  plan: boolean;
  /** Some plan that can be bought has the flows. */
  onSale: boolean;
  forms: boolean;
  ai: boolean;
  aiAnswers: boolean;
  /** Tickets: on in the workspace, off there, or not in the plan. */
  tickets: 'on' | 'off' | 'out';
  available: boolean;
  flows: Stored[];
  chatForms: WidgetForm[];
  runs: FlowRunView[];
  articles: { slug: string; title: string }[];
  departments: { id: string; name: string }[];
  settings: Record<string, unknown>;
  rules: Record<string, unknown>[];
  refuse: { match: RegExp; status: number; body: unknown } | null;
  requests: { method: string; url: string; body: Record<string, unknown> | null }[];
}
export const server = {} as FakeServer;
export const sent = (method: string, part: string) => server.requests.filter((r) => r.method === method && r.url.includes(part));

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refs = () => ({
  formsPlanned: server.forms, forms: server.chatForms, articles: new Set(server.articles.map((a) => a.slug)),
  departments: new Set(server.departments.map((d) => d.id)), ai: !server.ai ? 'out' as const : server.aiAnswers ? 'on' as const : 'off' as const,
  tickets: server.tickets,
});
function detail(f: Stored): FlowDetail {
  return {
    id: f.id, name: f.name, status: f.live_revision === null ? 'draft' : f.paused ? 'paused' : 'live', steps: f.draft.steps.length, draft_version: f.draft_version,
    live_revision: f.live_revision, changed: f.live_revision !== null && JSON.stringify(f.draft) !== JSON.stringify(f.revisions[f.live_revision - 1]), updated_at: '2026-12-26T10:00:00.000Z',
    draft: f.draft, images: Object.fromEntries(flowImageKeys(f.draft).map((key) => [key, `https://files.example/${key}`])), validation: validateFlow(f.draft, refs()),
  };
}

function flowsRoute(method: string, rest: string, query: string, body: Record<string, unknown>): Response {
  const [id, act] = rest.split('/').filter(Boolean);
  if (id === 'runs') return json({ runs: server.runs });
  if (!id && method === 'GET') return json({ available: server.available, planned: server.plan, limit: 20, flows: server.flows.map((f) => { const { draft: _d, images: _i, validation: _v, ...summary } = detail(f); return summary; }) });
  const flow = server.flows.find((f) => f.id === id);
  if (id && !flow) return json({ error: 'flow_not_found' }, 404);
  const read = (input: unknown) => cleanFlowDocument(input, WS);
  if (method === 'DELETE') { server.flows = server.flows.filter((f) => f !== flow); return json(null, 204); }
  if (flow && !act && method === 'GET') return json({ flow: detail(flow) });
  if (act === 'revisions') return json({ revisions: flow!.revisions.map((d, i) => ({ revision: i + 1, created_at: '2026-12-26T10:00:00.000Z', by: 'Operator', steps: d.steps.length, live: flow!.live_revision === i + 1 })).reverse() });
  if (act === 'pause') { flow!.paused = true; return json({ flow: detail(flow!) }); }
  if (!server.plan) return json({ error: 'plan_upgrade_required', denied: ['visitor_flows'] }, 403);
  if (act === 'images') return json({ key: `workspace/${WS}/widget/flow/${crypto.randomUUID()}-blue.png`, url: 'https://files.example/new.png' }, 201);
  if (act === 'resume') {
    const { problems, warnings } = validateFlow(flow!.revisions[flow!.live_revision! - 1], refs());
    if (problems.length) return json({ error: 'flow_not_publishable', problems, warnings }, 422);
    flow!.paused = false;
    return json({ flow: detail(flow!) });
  }
  if (act === 'duplicate' || !id) {
    const draft = act ? flow!.draft : body.draft ?? { v: 1, start: '', steps: [] };
    const doc = read(draft);
    if (doc.ok === false) return json({ error: 'flow_invalid', problem: doc.problem, step: doc.step, at: doc.at }, 400);
    const made: Stored = { id: crypto.randomUUID(), name: String(body.name), draft: doc.value, draft_version: 1, live_revision: null, paused: false, revisions: [] };
    server.flows = [...server.flows, made];
    return json({ flow: detail(made) }, 201);
  }
  if (body.expected_version !== flow!.draft_version) return json({ error: 'flow_conflict', flow: detail(flow!) }, 409);
  if (act === 'publish') {
    const { problems, warnings } = validateFlow(flow!.draft, refs());
    if (problems.length) return json({ error: 'flow_not_publishable', problems, warnings }, 422);
    flow!.revisions = [...flow!.revisions, flow!.draft];
    Object.assign(flow!, { live_revision: flow!.revisions.length, paused: false });
  } else if (act === 'restore') {
    Object.assign(flow!, { draft: flow!.revisions[Number(body.revision) - 1], draft_version: flow!.draft_version + 1 });
  } else {
    const doc = body.draft ? read(body.draft) : null;
    if (doc?.ok === false) return json({ error: 'flow_invalid', problem: doc.problem, step: doc.step, at: doc.at }, 400);
    Object.assign(flow!, { name: body.name ?? flow!.name, draft: doc?.ok ? doc.value : flow!.draft, draft_version: flow!.draft_version + 1 });
  }
  return json({ flow: detail(flow!) });
}

function serve(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  server.requests.push({ method, url, body });
  if (server.refuse?.match.test(`${method} ${url}`)) {
    const { status, body: answer } = server.refuse;
    server.refuse = null;
    return json(answer, status);
  }
  const flows = url.match(/\/api\/widget-flows\/[^/?]+([^?]*)(?:\?(.*))?$/);
  if (flows) return flowsRoute(method, flows[1], flows[2] ?? '', body ?? {});
  if (url.includes('/api/widget-forms/')) return json({ available: server.forms, forms: server.chatForms });
  if (url.includes('/smart-rules')) return json({ rules: server.rules });
  if (url.includes('/knowledge') || url.includes('/kb')) return json({ articles: server.articles.map((a, i) => ({ id: `a${i}`, status: 'published', locale: 'en', ...a })) });
  if (url.endsWith('/api/plans')) return json({ plans: [{ entitlements: { visitor_flows: server.onSale } }] });
  if (url.includes('/effective')) {
    return json({ modules: { ai_assistant: { value: server.ai } }, channels: {}, limits: {}, features: { widget_attachments: { value: true }, visitor_flows: { value: server.plan }, advanced_forms: { value: server.forms }, widget_tickets: { value: server.tickets !== 'out' } } });
  }
  if (url.includes('/templates')) return json({ templates: [], selectedOptions: {}, booking: { ready: false, brandUrl: null, departments: server.departments } });
  if (url.includes('/welcome')) return json({ default_text: '', ai_greeting: false, ai_answers: server.aiAnswers });
  if (url.includes('/directory')) return json({ departments: server.departments });
  if (url.endsWith(`/api/widget-settings/${WS}`)) return json({ settings: { ...server.settings, ticket_mode: server.tickets === 'on' ? 'both' : 'off' } });
  return json({}, 404);
}

export function fakeServer() {
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.scrollIntoView ??= () => undefined;
    Element.prototype.hasPointerCapture ??= () => false;
    // jsdom's File has no arrayBuffer().
    (File.prototype as { arrayBuffer?: unknown }).arrayBuffer ??= function read(this: File) {
      return new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.readAsArrayBuffer(this);
      });
    };
    clearEffectiveEntitlementsCache();
    Object.assign(server, {
      plan: true, onSale: true, forms: true, ai: true, aiAnswers: true, tickets: 'out', available: true, flows: [], chatForms: [], runs: [], rules: [], refuse: null, requests: [],
      articles: [{ slug: 'returns', title: 'How returns work' }], departments: [{ id: SALES, name: 'Sales' }, { id: HELP, name: 'Support' }],
      settings: { workspace_id: WS, primary_color: '#0B7D6C', attachments_enabled: false, locale: 'en', home_cards: [], widget_template_options: {} },
    } satisfies FakeServer);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(String(url), init)));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
}

export function show(ui: ReactNode, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } } });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <MemoryRouter><UnsavedChangesGate>{node}</UnsavedChangesGate></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(wrap(ui));
  return { ...view, again: (next: ReactNode) => view.rerender(wrap(next)) };
}

/** Choices, then the team or the end: whole enough to be published. */
export const aDocument = (): FlowDocument => ({
  v: 1, start: 'hello1', steps: [
    { id: 'hello1', type: 'choices', style: 'quick', text: 'What is wrong?', choices: [
      { id: 'sizeaa', label: 'Wrong size', action: { type: 'goto', step: 'teamaa' } },
      { id: 'nothin', label: 'Nothing', action: { type: 'goto', step: 'byeaaa' } },
    ] },
    { id: 'teamaa', type: 'handoff', text: 'One moment.', department_id: '' },
    { id: 'byeaaa', type: 'finish', text: 'Goodbye.' },
  ],
});
export const aFlow = (patch: Partial<Stored> = {}): Stored => ({ id: W1, name: 'Returns', draft: aDocument(), draft_version: 4, live_revision: null, paused: false, revisions: [], ...patch });
export const live = (patch: Partial<Stored> = {}): Stored => aFlow({ live_revision: 1, revisions: [aDocument()], ...patch });
