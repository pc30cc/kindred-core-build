// @vitest-environment node
/**
 * Owner decision 8 (server/services/ai/healthAlerts.ts): a dead model, a
 * rejected key or an empty quota is mailed to every platform admin, at most
 * once per 6 h per (provider, model | '*'), deduplicated in the database
 * (ai_model_health.last_alerted_at, one conditional UPDATE), never with a
 * key in it, in each admin's language when the platform's mail languages
 * have it; and the dashboard banner lists the live marks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  mails: [] as Array<{ to: string; subject: string; text: string; html: string; locale?: string; templateSlug?: string; templateData?: Record<string, string>; localizedData?: Record<string, Record<string, string>> }>,
  locales: {} as Record<string, string>,
  allowed: ['fa', 'en', 'tr'] as string[],
  sendFails: false,
}));

/** Enough PostgREST for the module: eq, in, the claim's `or(…is.null,…lt."iso")`, update … select. */
function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let patch: Row | null = null;
      const rows = () => (state.tables[table] ??= []);
      const run = () => {
        const hit = rows().filter((r) => filters.every((f) => f(r)));
        if (patch) for (const r of hit) Object.assign(r, patch);
        return { data: structuredClone(hit), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        update: (p: Row) => { patch = p; return b; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; },
        or: (expr: string) => {
          const m = /^(\w+)\.is\.null,\1\.lt\."([^"]+)"$/.exec(expr);
          if (!m) throw new Error(`unexpected or(): ${expr}`);
          const [, col, cutoff] = m;
          filters.push((r) => r[col] == null || String(r[col]) < cutoff);
          return b;
        },
        maybeSingle: async () => { const o = run(); return { data: o.data[0] ?? null, error: null }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/services/email/index.js', () => ({
  sendPlatformEmail: async (_c: unknown, m: { to: string; subject: string; text: string; html: string; locale?: string; templateSlug?: string }) => {
    state.mails.push(m);
    return state.sendFails ? { success: false, provider: 'stub', errorCode: 'unconfigured' } : { success: true, provider: 'stub' };
  },
  resolveEmailScope: async (_c: unknown, locale: string) => {
    const primary = state.allowed.includes(locale) ? locale : state.allowed[0];
    return { edition: 'iran', locales: [primary, state.allowed[0], 'en'] };
  },
}));
vi.mock('../../../server/services/operatorLocale.js', () => ({
  operatorLocale: async (_c: unknown, id: string) => state.locales[id] ?? 'en',
}));
vi.mock('../../../server/services/auth-email.js', () => ({ resolveAppBaseUrl: async () => 'https://app.example.test' }));

const { aiAlertKind, claimAiAlertSlot, composeAiAlertMail, sendAiHealthAlert, activeAiAlerts, AI_ALERT_INTERVAL_MS, AI_ALERT_WORDS } =
  await import('../../../server/services/ai/healthAlerts');

const config = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as never;
const KEY = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);

beforeEach(() => {
  state.mails = [];
  state.locales = { a1: 'fa', a2: 'en', a3: 'tr' };
  state.allowed = ['fa', 'en', 'tr'];
  state.sendFails = false;
  state.tables = {
    ai_model_health: [
      { provider: 'openai', model_key: 'gpt-5-nano', state: 'dead', failure_class: 'model_unavailable', cooldown_until: new Date(T0 + 6 * 3600_000).toISOString(), last_failure_at: new Date(T0).toISOString(), last_alerted_at: null },
      { provider: 'anthropic', model_key: '*', state: 'cooling', failure_class: 'auth', cooldown_until: new Date(T0 + 600_000).toISOString(), last_failure_at: new Date(T0).toISOString(), last_alerted_at: null },
    ],
    user_roles: [{ user_id: 'a1', role: 'admin' }, { user_id: 'a2', role: 'admin' }, { user_id: 'a3', role: 'admin' }, { user_id: 'u9', role: 'user' }],
    profiles: [
      { id: 'a1', email: 'one@example.test' }, { id: 'a2', email: 'two@example.test' }, { id: 'a3', email: 'three@example.test' },
      { id: 'u9', email: 'nine@example.test' },
    ],
    app_runtime_config: [{ key: 'ai_model_routing', value: { chain: [{ provider: 'openai', model: 'gpt-5-nano' }] } }],
  };
});

describe('what is worth an alert', () => {
  it('a dead model, a rejected key, an empty quota; nothing else', () => {
    expect(aiAlertKind({ model: 'gpt-5-nano', state: 'dead', failureClass: 'model_unavailable' })).toBe('model_dead');
    expect(aiAlertKind({ model: 'gpt-6', state: 'dead', failureClass: 'model_incompatible' })).toBe('model_dead');
    expect(aiAlertKind({ model: '*', state: 'cooling', failureClass: 'auth' })).toBe('auth');
    expect(aiAlertKind({ model: '*', state: 'cooling', failureClass: 'provider_quota' })).toBe('quota');
    expect(aiAlertKind({ model: 'gpt-6', state: 'cooling', failureClass: 'rate_limited' })).toBeNull();
    expect(aiAlertKind({ model: 'gpt-6', state: 'cooling', failureClass: 'overloaded' })).toBeNull();
    expect(aiAlertKind({ model: '*', state: 'ok', failureClass: 'auth' })).toBeNull();
  });
});

describe('at most once per 6 hours per (provider, model), across processes', () => {
  it('the database slot is claimed once per window', async () => {
    expect(await claimAiAlertSlot(config, 'openai', 'gpt-5-nano', T0)).toBe(true);
    expect(await claimAiAlertSlot(config, 'openai', 'gpt-5-nano', T0 + 1000)).toBe(false);
    expect(await claimAiAlertSlot(config, 'openai', 'gpt-5-nano', T0 + AI_ALERT_INTERVAL_MS - 1000)).toBe(false);
    // Another provider/model has its own slot.
    expect(await claimAiAlertSlot(config, 'anthropic', '*', T0 + 1000)).toBe(true);
    expect(await claimAiAlertSlot(config, 'openai', 'gpt-5-nano', T0 + AI_ALERT_INTERVAL_MS + 1000)).toBe(true);
  });

  it('two processes marking the same model at once send one set of mails', async () => {
    const input = { kind: 'model_dead' as const, provider: 'openai', model: 'gpt-5-nano', lastError: 'gone' };
    const [a, b] = await Promise.all([sendAiHealthAlert(config, input, T0), sendAiHealthAlert(config, input, T0)]);
    expect(a + b).toBe(3);
    expect(state.mails).toHaveLength(3);
    expect(await sendAiHealthAlert(config, input, T0 + 3600_000)).toBe(0);
    expect(state.mails).toHaveLength(3);
    expect(await sendAiHealthAlert(config, input, T0 + AI_ALERT_INTERVAL_MS + 1)).toBe(3);
  });

  it('goes to platform admins only, in their language when the platform mails in it', async () => {
    await sendAiHealthAlert(config, { kind: 'auth', provider: 'anthropic', model: '*' }, T0);
    expect(state.mails.map((m) => m.to).sort()).toEqual(['one@example.test', 'three@example.test', 'two@example.test']);
    const byTo = Object.fromEntries(state.mails.map((m) => [m.to, m]));
    expect(byTo['one@example.test'].locale).toBe('fa');
    expect(byTo['one@example.test'].subject).toBe('کلید ارائه‌دهندهٔ هوش مصنوعی رد شد: Anthropic');
    expect(byTo['two@example.test'].subject).toBe('AI provider key rejected: Anthropic');
    expect(byTo['three@example.test'].locale).toBe('tr');
    expect(byTo['two@example.test'].text).toContain('https://app.example.test/admin/providers?type=ai');

    // Iran mails in Persian only: every admin gets Persian.
    state.mails = [];
    state.allowed = ['fa'];
    await sendAiHealthAlert(config, { kind: 'model_dead', provider: 'openai', model: 'gpt-5-nano' }, T0);
    expect(state.mails.every((m) => m.locale === 'fa')).toBe(true);
  });
});

describe('a slot nobody was told about is given back', () => {
  it('every send refused: the next mark tries again instead of staying silent for 6 h', async () => {
    state.sendFails = true;
    const input = { kind: 'model_dead' as const, provider: 'openai', model: 'gpt-5-nano' };
    expect(await sendAiHealthAlert(config, input, T0)).toBe(0);
    expect(state.tables.ai_model_health[0].last_alerted_at).toBeNull();
    state.sendFails = false;
    expect(await sendAiHealthAlert(config, input, T0 + 60_000)).toBe(3);
  });
});

describe('no key in the mail', () => {
  it('goes out as the stored template ai_model_alert, every language\'s values redacted', async () => {
    await sendAiHealthAlert(config, { kind: 'auth', provider: 'anthropic', model: '*', lastError: `401 Incorrect API key provided: ${KEY}` }, T0);
    expect(state.mails.length).toBe(3);
    for (const m of state.mails) {
      expect(m.templateSlug).toBe('ai_model_alert');
      expect(Object.keys(m.templateData ?? {}).sort()).toEqual(['action_url', 'alert_title', 'last_error', 'todo', 'what']);
      expect(Object.keys(m.localizedData ?? {}).sort()).toEqual(['en', 'fa', 'tr']);
      expect(JSON.stringify(m)).not.toContain(KEY);
      expect(JSON.stringify(m)).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
    }
  });

  it('the provider error is redacted and nothing else carries a secret', () => {
    for (const locale of ['en', 'fa', 'tr']) {
      for (const kind of ['model_dead', 'auth', 'quota'] as const) {
        const mail = composeAiAlertMail({
          kind, provider: 'openai', model: 'gpt-5-nano',
          lastError: `401 Incorrect API key provided: ${KEY}. Authorization: Bearer ${KEY}`,
        }, locale, 'https://app.example.test/admin/providers?type=ai');
        const all = `${mail.subject}\n${mail.text}\n${mail.html}`;
        expect(all, `${locale} ${kind}`).not.toContain(KEY);
        expect(all).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
        expect(all).toContain('OpenAI');
      }
    }
  });

  it('the copy exists in en, fa and tr and names no brand', () => {
    const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
      v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
    expect(keys(AI_ALERT_WORDS.fa).sort()).toEqual(keys(AI_ALERT_WORDS.en).sort());
    expect(keys(AI_ALERT_WORDS.tr).sort()).toEqual(keys(AI_ALERT_WORDS.en).sort());
    expect(JSON.stringify(AI_ALERT_WORDS)).not.toMatch(/webyar|respok|وب‌یار|وبیار/i);
  });

  it('HTML-escapes the model id and the error', () => {
    const mail = composeAiAlertMail({ kind: 'model_dead', provider: 'openai', model: 'x<script>', lastError: '<img onerror=1>' }, 'en', 'https://a/b');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('<img');
  });
});

describe('the dashboard banner', () => {
  it('lists the live marks worth an alert, chain models first', async () => {
    const alerts = await activeAiAlerts(config, T0 + 1000);
    expect(alerts).toEqual([
      expect.objectContaining({ kind: 'model_dead', provider: 'openai', model: 'gpt-5-nano', inChain: true }),
      expect.objectContaining({ kind: 'auth', provider: 'anthropic', model: '*', inChain: false }),
    ]);
    // Once a mark has run out it is not shown.
    expect((await activeAiAlerts(config, T0 + 3600_000)).map((a) => a.provider)).toEqual(['openai']);
  });
});
