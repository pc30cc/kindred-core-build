/**
 * What the AI is configured with reaches it whole: a failed read is never an
 * empty answer (settings.ts, runtimeConfig.ts, platformSettings.ts), and a
 * rule or an operator's note is reported as used only when the prompt really
 * carries it (prompt.ts, guidance.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSettings } from './helpers/engineFixtures.js';

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; code?: string } | null; count?: number };
interface Call { table: string; op: 'select' | 'insert' | 'update'; payload?: Row; order?: { column: string; ascending: boolean }; limit?: number }

const h = vi.hoisted(() => ({
  answer: (() => ({ data: null, error: null })) as (call: Call) => Result,
  calls: [] as Call[],
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const call: Call = { table, op: 'select' };
      const run = async () => { h.calls.push(call); return h.answer(call); };
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain, in: () => chain,
        order: (column: string, o: { ascending: boolean }) => { call.order = { column, ascending: o.ascending }; return chain; },
        limit: (n: number) => { call.limit = n; return chain; },
        insert: (payload: Row) => { call.op = 'insert'; call.payload = payload; return chain; },
        update: (payload: Row) => { call.op = 'update'; call.payload = payload; return chain; },
        maybeSingle: run, single: run,
        then: (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad),
      };
      return chain;
    },
  }),
}));
vi.mock('../../../server/lib/cacheBus.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/cacheBus.js')>()), publishCacheInvalidation: () => undefined,
}));
vi.mock('../../../server/middleware/adminBypass.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/adminBypass.js')>()), isGlobalAdmin: async () => true,
}));

const { getOrCreateSettings } = await import('../../../server/services/ai-agent/settings.js');
const { loadAiAgentRuntimeConfig, invalidateRuntimeConfig } = await import('../../../server/services/ai-agent/runtimeConfig.js');
const {
  getPlatformAiAgentSettings, updatePlatformAiAgentSettings, isPlatformSettingsLookupFailed, __resetPlatformAiAgentSettingsCache,
} = await import('../../../server/services/ai-agent/platformSettings.js');
const { loadActiveGuidance, renderGuidanceBlock } = await import('../../../server/services/ai-agent/guidance.js');
const { maybeCreateLearningCandidateFromOperatorReply } = await import('../../../server/services/ai-agent/learning/candidates.js');
const { buildSystemPrompt, promptGuidanceRules } = await import('../../../server/services/ai-agent/prompt.js');

const CONFIG = {} as never;
const TIMEOUT = { message: 'statement timeout', code: '57014' };

beforeEach(() => {
  h.calls.length = 0;
  invalidateRuntimeConfig();
  __resetPlatformAiAgentSettingsCache();
});

describe('the workspace AI settings row', () => {
  it('a failed read is an error, and makes no row', async () => {
    h.answer = () => ({ data: null, error: TIMEOUT });
    await expect(getOrCreateSettings(CONFIG, 'ws-1')).rejects.toThrow('read failed');
    expect(h.calls.map((c) => c.op)).toEqual(['select']);
  });

  it('made by another request in between: that row is the answer', async () => {
    let made = false;
    h.answer = (call) => {
      if (call.op === 'insert') { made = true; return { data: null, error: { message: 'duplicate key', code: '23505' } }; }
      return { data: made ? { workspace_id: 'ws-1', agent_name: 'Aria' } : null, error: null };
    };
    expect((await getOrCreateSettings(CONFIG, 'ws-1')).agent_name).toBe('Aria');
  });
});

describe("the workspace's rules for a turn", () => {
  const topics = [{ id: 't-1', slug: 'pricing' }];
  const healthy = (call: Call): Result => ({
    data: call.table === 'ai_agent_settings' ? makeSettings() : call.table === 'ai_agent_topics' ? topics : [],
    error: null, count: 3,
  });
  const topicsDown = (call: Call): Result => (call.table === 'ai_agent_topics' ? { data: null, error: TIMEOUT } : healthy(call));

  it('the rules come in one order, also those of one priority', async () => {
    h.answer = healthy;
    await loadAiAgentRuntimeConfig(CONFIG, 'ws-1');
    expect(h.calls.find((c) => c.table === 'ai_agent_guidance_rules')?.order?.column).toBe('id');
  });

  it('a list that was not read is not kept as an empty one', async () => {
    h.answer = topicsDown;
    expect((await loadAiAgentRuntimeConfig(CONFIG, 'ws-1')).warnings).toContain('runtime_config_partial');
    h.answer = healthy;
    const next = await loadAiAgentRuntimeConfig(CONFIG, 'ws-1');
    expect(next.topics).toEqual(topics);
    expect(next.warnings).not.toContain('runtime_config_partial');
  });

  it('the last list read stands in for one that fails', async () => {
    vi.useFakeTimers();
    try {
      h.answer = healthy;
      await loadAiAgentRuntimeConfig(CONFIG, 'ws-1');
      vi.advanceTimersByTime(31_000);
      h.answer = topicsDown;
      expect((await loadAiAgentRuntimeConfig(CONFIG, 'ws-1')).topics).toEqual(topics);
    } finally { vi.useRealTimers(); }
  });
});

describe('the platform AI settings', () => {
  it('are not saved over a row that could not be read', async () => {
    h.answer = (call) => (call.op === 'select' ? { data: null, error: TIMEOUT } : { data: null, error: null });
    await expect(updatePlatformAiAgentSettings(CONFIG, { learning_enabled: false }, 'admin')).rejects.toThrow('platform_ai_settings_unavailable');
    expect(h.calls.some((c) => c.op !== 'select')).toBe(false);
  });

  it("a stored mark of a failed read is not believed, and the next save drops it", async () => {
    h.answer = () => ({ data: { id: 'x', metadata: { __lookup_failed: true, note: 'kept' } }, error: null });
    expect(isPlatformSettingsLookupFailed(await getPlatformAiAgentSettings(CONFIG))).toBe(false);
    await updatePlatformAiAgentSettings(CONFIG, { learning_enabled: false }, 'admin');
    const saved = h.calls.find((c) => c.op === 'update')?.payload?.metadata as Row;
    expect(saved.note).toBe('kept');
    expect(saved).not.toHaveProperty('__lookup_failed');
  });
});

describe("the operator's notes", () => {
  const note = (id: string, minute: number, body: string) => ({
    id, kind: 'direction', scope: 'next_turn', body, status: 'active', expires_at: null, created_at: `2026-11-01T10:0${minute}:00Z`,
  });
  const load = async (rows: ReturnType<typeof note>[]) => {
    h.answer = (call) => ({
      data: [...rows].sort((a, b) => (call.order?.ascending ? 1 : -1) * a.created_at.localeCompare(b.created_at)).slice(0, call.limit),
      error: null,
    });
    return (await loadActiveGuidance(CONFIG, 'ws-1', 'c-1')).items;
  };

  it('the longest note the composer takes reaches the AI', async () => {
    const body = 'z'.repeat(2_000);
    const items = await load([note('g-1', 1, body)]);
    expect(items).toHaveLength(1);
    expect(renderGuidanceBlock(items)).toContain(body);
  });

  it('out of room, the oldest is left out and not reported as used; the rest stay in order', async () => {
    const items = await load([1, 2, 3].map((n) => note(`g-${n}`, n, `${n}`.repeat(1_800))));
    expect(items.map((g) => g.id)).toEqual(['g-2', 'g-3']);
    const block = renderGuidanceBlock(items) || '';
    expect(block.indexOf('222')).toBeLessThan(block.indexOf('333'));
  });

  it('more notes than a turn carries: the newest ones', async () => {
    expect((await load([1, 2, 3, 4, 5, 6, 7].map((n) => note(`g-${n}`, n, 'short')))).map((g) => g.id))
      .toEqual(['g-2', 'g-3', 'g-4', 'g-5', 'g-6', 'g-7']);
  });
});

describe('the rules in the prompt', () => {
  const rule = (n: number, body = `body ${n}.`) => ({ id: `r-${n}`, type: 'custom', title: `Rule ${n}`, body, priority: n, enabled: true }) as never;
  const many = (count: number, body?: string) => Array.from({ length: count }, (_, i) => rule(i + 1, body));

  it('all forty Always and Never lines the Behavior page takes', () => {
    const lines = (word: string) => Array.from({ length: 40 }, (_, i) => `${word} ${i + 1}.`);
    const prompt = buildSystemPrompt(makeSettings(), 'en', {
      extendedInstructions: { do_list: lines('do'), dont_list: lines('dont') } as never,
    });
    for (const line of [...lines('do'), ...lines('dont')]) expect(prompt).toContain(`  - ${line}`);
  });

  it('every answer rule, not the first dozen', () => {
    const prompt = buildSystemPrompt(makeSettings(), 'en', { guidanceRules: many(20) });
    for (let n = 1; n <= 20; n += 1) expect(prompt).toContain(`Rule ${n}: body ${n}.`);
  });

  it('past the room there is, the rules left out are not reported as applied', () => {
    const rules = many(30, 'w'.repeat(900));
    const applied = promptGuidanceRules(rules);
    expect(applied.length).toBeGreaterThanOrEqual(12);
    expect(applied.length).toBeLessThan(30);
    const prompt = buildSystemPrompt(makeSettings(), 'en', { guidanceRules: rules });
    expect(prompt.match(/\] Rule \d+: /g)).toHaveLength(applied.length);
  });
});

it("a question kept for learning carries its own language: Persian written with letters Arabic shares is Persian", async () => {
  h.answer = (call) => {
    if (call.op === 'insert') return { data: { id: 'cand-1' }, error: null };
    if (call.table === 'ai_agent_settings') return { data: { learning_enabled: true }, error: null };
    if (call.table === 'ai_agent_runs') return { data: [{ id: 'r', status: 'handoff' }], error: null };
    if (call.table === 'conversation_messages') {
      return { data: [{ id: 'm-1', sender_type: 'contact', body: 'سلام من سوال دارم درباره سفارش شما' }], error: null };
    }
    return { data: null, error: null };
  };
  const result = await maybeCreateLearningCandidateFromOperatorReply(CONFIG, {
    workspaceId: 'ws-1', conversationId: 'c-1', operatorMessageId: 'm-2', operatorUserId: 'op-1',
    operatorMessageBody: 'سفارش شما فردا با پست ارسال می‌شود و کد رهگیری برایتان پیامک خواهد شد.',
  } as never);
  expect(result).toMatchObject({ created: true });
  expect(h.calls.find((c) => c.op === 'insert')?.payload?.locale).toBe('fa');
});
