/** The forms' screens over a server that keeps the contract of docs/visitor-widget/P3A.md §4.2 (the shared rule decides what is valid). */
import { beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { UnsavedChangesGate } from '@/features/unsaved/UnsavedChangesGate';
import { cleanFormDocument, type FormDocument, type FormPlacement } from '../../../../shared/widgetForms';
import type { FormSubmission, WidgetForm } from '@/lib/widget-forms-api';

export const WS = '55555555-5555-4555-8555-555555555555';
export const F1 = '11111111-1111-4111-8111-111111111111';

export interface FakeServer {
  plan: boolean;
  /** Some plan that can be bought has the forms. */
  onSale: boolean;
  migrated: boolean;
  forms: WidgetForm[];
  submissions: FormSubmission[];
  settings: Record<string, unknown>;
  prechat: Record<string, unknown>;
  departments: { id: string; name: string }[];
  visitorLanguages: Record<string, unknown> | null;
  /** The next request of `method url-part` is answered with this instead. */
  refuse: { match: RegExp; status: number; body: unknown } | null;
  requests: { method: string; url: string; body: Record<string, unknown> | null }[];
}
export const server = {} as FakeServer;
export const sent = (method: string, part: string) => server.requests.filter((r) => r.method === method && r.url.includes(part));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function serve(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  server.requests.push({ method, url, body });
  if (server.refuse?.match.test(`${method} ${url}`)) {
    const { status, body: answer } = server.refuse;
    server.refuse = null;
    return json(answer, status);
  }
  const forms = url.match(/\/api\/widget-forms\/[^/?]+(?:\/([^/?]+))?(?:\?(.*))?$/);
  if (forms) {
    if (!server.migrated) return json({ error: 'forms_migration_required' }, 409);
    const [, id, query] = forms;
    if (id === 'submissions') {
      const before = new URLSearchParams(query).get('before');
      return json({ submissions: server.submissions.filter((s) => !before || s.created_at < before).slice(0, 50) });
    }
    if (method === 'GET') return json({ available: server.plan, forms: server.forms });
    const form = server.forms.find((f) => f.id === id);
    if (method !== 'POST' && !form) return json({ error: 'form_not_found' }, 404);
    if (method === 'DELETE') { server.forms = server.forms.filter((f) => f !== form); return json({ ok: true }); }
    // Turning one off is the one change accepted without the plan.
    const turnsOff = method === 'PUT' && body!.enabled === false && !('name' in body!) && !('document' in body!);
    if (!server.plan && !turnsOff) return json({ error: 'plan_upgrade_required' }, 403);
    const placement = (form?.placement ?? body!.placement) as FormPlacement;
    if (form && body!.expected_revision !== form.revision) return json({ error: 'form_conflict', form }, 409);
    let document = form?.document as FormDocument;
    if (body!.document) {
      const read = cleanFormDocument(body!.document, placement);
      if (read.ok === false) return json({ error: 'form_invalid', problem: read.problem, field: read.field, at: read.at }, 400);
      document = read.value;
    }
    const next: WidgetForm = {
      id: form?.id ?? crypto.randomUUID(), placement, document,
      name: String(body!.name ?? form?.name), enabled: (body!.enabled ?? form?.enabled ?? true) as boolean,
      revision: (form?.revision ?? 0) + (body!.document ? 1 : 0),
    };
    server.forms = form ? server.forms.map((f) => (f === form ? next : f)) : [...server.forms, next];
    return json({ form: next }, form ? 200 : 201);
  }
  if (url.endsWith('/platform/public')) return json({ settings: { id: 'p', prechat_name_policy: 'default_on', prechat_email_policy: 'force_on', prechat_phone_policy: 'force_off' } });
  if (url.endsWith(`/${WS}/prechat`)) return json({ settings: server.prechat });
  if (url.endsWith('/api/plans')) return json({ plans: [{ entitlements: { advanced_forms: server.onSale } }] });
  if (url.includes('/effective')) {
    const on = { value: true };
    return json({ modules: {}, channels: {}, limits: {}, features: { widget_prechat_form: on, widget_attachments: on, widget_appearance: on, advanced_forms: { value: server.plan } } });
  }
  if (url.includes('/directory')) return json({ departments: server.departments });
  if (url.endsWith(`/api/widget-settings/${WS}`)) {
    if (method === 'PATCH') server.settings = { ...server.settings, ...body };
    return json({ settings: server.settings, visitor_languages: server.visitorLanguages });
  }
  return json({}, 404);
}

export function fakeServer() {
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.scrollIntoView ??= () => undefined;
    Element.prototype.hasPointerCapture ??= () => false;
    Object.assign(server, {
      plan: true, onSale: true, migrated: true, forms: [], submissions: [], departments: [], visitorLanguages: null, refuse: null, requests: [],
      prechat: { workspace_id: WS, ask_name: true, ask_email: true, ask_phone: false, require_name: false, require_email: true, prechat_timing: 'always' },
      settings: { workspace_id: WS, primary_color: '#0B7D6C', attachments_enabled: false, locale: 'en' },
    } satisfies FakeServer);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(String(url), init)));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
}

export function show(ui: ReactNode, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <MemoryRouter><UnsavedChangesGate>{ui}</UnsavedChangesGate></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

export const aForm = (patch: Partial<WidgetForm> = {}): WidgetForm => ({
  id: F1, placement: 'chat', name: 'Return request', enabled: true, revision: 3,
  document: { title: 'Return', intro: '', fields: [
    { id: 'aaaaaaaa', type: 'short_text', label: 'Order number', state: 'required' },
    { id: 'bbbbbbbb', type: 'date', label: 'Bought on', state: 'optional', range: 'past' },
  ] },
  ...patch,
});
