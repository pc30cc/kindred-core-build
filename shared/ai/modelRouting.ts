/**
 * The platform's AI routing (`app_runtime_config.ai_model_routing`): the
 * default model, its ordered fallbacks, the embedding provider and the
 * failover budget. Pure: validation and reading only, shared by Core (the
 * only writer is PUT /api/admin/ai/routing, server/routes/adminAiModels.ts)
 * and the panel (Super Admin → Providers → AI → Routing).
 *
 * Docs: docs/operations/AI_MODELS.md, "Super Admin runbook".
 */
import { EMBEDDING_MODEL, catalogProvider, isCatalogProvider, isValidModelId } from './modelCatalog.js';

export const AI_MODEL_ROUTING_KEY = 'ai_model_routing';

/** Keys written only through their own validated, audited route; the generic runtime-config route refuses them. */
export const AI_ROUTING_PROTECTED_KEYS = [AI_MODEL_ROUTING_KEY, 'ai_conversation_profile'] as const;

export function isAiRoutingProtectedKey(key: unknown): boolean {
  return typeof key === 'string' && (AI_ROUTING_PROTECTED_KEYS as readonly string[]).includes(key);
}

export interface RouteRef {
  provider: string;
  model: string;
}

export interface FailoverBudget {
  max_attempts: number;
  interactive_deadline_ms: number;
  background_deadline_ms: number;
}

export interface AiModelRouting {
  version: number;
  /** Head = the platform default; the rest are the fallbacks, in order. */
  chain: RouteRef[];
  embedding: RouteRef | null;
  failover: FailoverBudget;
  updated_by?: string | null;
  updated_at?: string | null;
}

/** Owner decision 12 (2026-12-16): interactive 40 s / 3 attempts; background 90 s. */
export const DEFAULT_FAILOVER: FailoverBudget = Object.freeze({
  max_attempts: 3,
  interactive_deadline_ms: 40_000,
  background_deadline_ms: 90_000,
});

export const ROUTING_LIMITS = Object.freeze({
  maxChain: 8,
  attempts: [1, 6] as const,
  interactive: [5_000, 120_000] as const,
  background: [10_000, 300_000] as const,
});

export type RoutingProblem =
  | { code: 'invalid_body'; field?: string }
  | { code: 'chain_empty' }
  | { code: 'chain_too_long' }
  | { code: 'unknown_provider'; field: string }
  | { code: 'invalid_model'; field: string }
  | { code: 'duplicate_entry'; field: string }
  | { code: 'embedding_unsupported'; field: string }
  | { code: 'invalid_failover'; field: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readRef(value: unknown): RouteRef | null {
  const r = asRecord(value);
  if (!r) return null;
  const provider = typeof r.provider === 'string' ? r.provider.trim() : '';
  const model = typeof r.model === 'string' ? r.model.trim() : '';
  return provider && model ? { provider, model } : null;
}

function intIn(value: unknown, [min, max]: readonly [number, number]): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * The Super Admin's save, validated in shape only (provider ids, model id
 * syntax, no duplicates, the budget's bounds). Whether each model is enabled
 * and priced is the server's check (422 price_required), which needs the
 * database.
 */
export function parseRoutingInput(
  input: unknown,
): { ok: true; value: Omit<AiModelRouting, 'version' | 'updated_by' | 'updated_at'> } | { ok: false; problem: RoutingProblem } {
  const body = asRecord(input);
  if (!body) return { ok: false, problem: { code: 'invalid_body' } };
  if (!Array.isArray(body.chain)) return { ok: false, problem: { code: 'invalid_body', field: 'chain' } };
  if (body.chain.length === 0) return { ok: false, problem: { code: 'chain_empty' } };
  if (body.chain.length > ROUTING_LIMITS.maxChain) return { ok: false, problem: { code: 'chain_too_long' } };
  const chain: RouteRef[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.chain.length; i++) {
    const raw = asRecord(body.chain[i]);
    const field = `chain.${i}`;
    if (!raw || !isCatalogProvider(raw.provider)) return { ok: false, problem: { code: 'unknown_provider', field } };
    if (!isValidModelId(raw.model)) return { ok: false, problem: { code: 'invalid_model', field } };
    const key = `${raw.provider}\u0000${raw.model}`;
    if (seen.has(key)) return { ok: false, problem: { code: 'duplicate_entry', field } };
    seen.add(key);
    chain.push({ provider: raw.provider, model: raw.model });
  }

  let embedding: RouteRef | null = null;
  if (body.embedding !== undefined && body.embedding !== null) {
    const raw = asRecord(body.embedding);
    if (!raw || !isCatalogProvider(raw.provider)) return { ok: false, problem: { code: 'unknown_provider', field: 'embedding' } };
    if (!catalogProvider(raw.provider)?.embeddings) return { ok: false, problem: { code: 'embedding_unsupported', field: 'embedding' } };
    // The vector index is 1536-dimension text-embedding-3-small: another
    // model needs a re-index, which is the owner's decision, not a setting.
    const model = raw.model === undefined ? EMBEDDING_MODEL : raw.model;
    if (model !== EMBEDDING_MODEL) return { ok: false, problem: { code: 'embedding_unsupported', field: 'embedding.model' } };
    embedding = { provider: raw.provider, model };
  }

  const f = asRecord(body.failover) ?? {};
  const failover: FailoverBudget = { ...DEFAULT_FAILOVER };
  if (f.max_attempts !== undefined) {
    const n = intIn(f.max_attempts, ROUTING_LIMITS.attempts);
    if (n === null) return { ok: false, problem: { code: 'invalid_failover', field: 'failover.max_attempts' } };
    failover.max_attempts = n;
  }
  if (f.interactive_deadline_ms !== undefined) {
    const n = intIn(f.interactive_deadline_ms, ROUTING_LIMITS.interactive);
    if (n === null) return { ok: false, problem: { code: 'invalid_failover', field: 'failover.interactive_deadline_ms' } };
    failover.interactive_deadline_ms = n;
  }
  if (f.background_deadline_ms !== undefined) {
    const n = intIn(f.background_deadline_ms, ROUTING_LIMITS.background);
    if (n === null) return { ok: false, problem: { code: 'invalid_failover', field: 'failover.background_deadline_ms' } };
    failover.background_deadline_ms = n;
  }
  return { ok: true, value: { chain, embedding, failover } };
}

/**
 * A stored row, read leniently: unknown providers and malformed entries are
 * dropped (never invented), a missing budget reads the defaults. null when
 * there is no usable row.
 */
export function readStoredRouting(value: unknown): AiModelRouting | null {
  const row = asRecord(value);
  if (!row || !Array.isArray(row.chain)) return null;
  const chain: RouteRef[] = [];
  const seen = new Set<string>();
  for (const raw of row.chain) {
    const ref = readRef(raw);
    if (!ref || !isCatalogProvider(ref.provider) || !isValidModelId(ref.model)) continue;
    const key = `${ref.provider}\u0000${ref.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    chain.push(ref);
  }
  const embeddingRef = readRef(row.embedding);
  const embedding = embeddingRef && catalogProvider(embeddingRef.provider)?.embeddings ? embeddingRef : null;
  const f = asRecord(row.failover) ?? {};
  return {
    version: Number.isInteger(row.version) ? (row.version as number) : 0,
    chain,
    embedding,
    failover: {
      max_attempts: intIn(f.max_attempts, ROUTING_LIMITS.attempts) ?? DEFAULT_FAILOVER.max_attempts,
      interactive_deadline_ms: intIn(f.interactive_deadline_ms, ROUTING_LIMITS.interactive) ?? DEFAULT_FAILOVER.interactive_deadline_ms,
      background_deadline_ms: intIn(f.background_deadline_ms, ROUTING_LIMITS.background) ?? DEFAULT_FAILOVER.background_deadline_ms,
    },
    updated_by: typeof row.updated_by === 'string' ? row.updated_by : null,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}
