/**
 * The Super Admin's AI providers, models, prices and routing
 * (server/routes/adminAiModels.ts, mounted at /api/admin/ai).
 *
 * A key is only ever sent (on save), never received: the overview says
 * whether one is set and its fingerprint. A refusal comes back as
 * AiModelsApiError with the server's code (`price_required`,
 * `migration_required`, …) and the field it is about.
 *
 * Kept out of the aiAgentApi aggregate on purpose (its method count is
 * pinned).
 */
import { API_BASE } from '@/lib/apiBase';
import type { ModelCapabilities, SuggestedPrice } from '../../shared/ai/modelCatalog';
import type { AiModelRouting, FailoverBudget, RouteRef } from '../../shared/ai/modelRouting';

export type { AiModelRouting, FailoverBudget, RouteRef };

export interface AiProviderState {
  id: string;
  label: string;
  requiresBaseUrl: boolean;
  embeddings: boolean;
  takesOrgId: boolean;
  keyOptional: boolean;
  json: boolean;
  tools: boolean;
  provider: string;
  enabled: boolean;
  secretSet: boolean;
  fingerprint: string | null;
  keyUnreadable: boolean;
  baseUrl: string | null;
  orgId: string | null;
  options: Record<string, unknown>;
  lastTest: { at: string; ok: boolean; error: string | null; latencyMs: number | null } | null;
  modelsSyncedAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  usable: boolean;
}

export interface AiModelPrice {
  rateCardId: string;
  version: number;
  effectiveFrom: string | null;
  input: string | null;
  output: string | null;
  cachedInput: string | null;
  embedding: string | null;
}

export interface AiModelRow {
  provider: string;
  model: string;
  displayName: string | null;
  kind: 'chat' | 'embedding';
  lifecycle: 'active' | 'deprecated' | 'retired';
  storedLifecycle: 'active' | 'deprecated' | 'retired';
  retiresAt: string | null;
  replacement: string | null;
  selectable: boolean;
  workspaceSelectable: boolean;
  capabilities: ModelCapabilities;
  source: string;
  notListedByProvider: boolean;
  health: { state: 'ok' | 'cooling' | 'dead'; until: number | null };
  chainPosition: number | null;
  price: AiModelPrice | null;
  priced: boolean;
  suggestedPrice: SuggestedPrice | null;
  /** usd: provider cost (decimal string); irr: customer price in the wallet's unit; customer: in `currency`. */
  perConversation: { usd: string | null; irr: number | null; customer: number | null };
  /** Customer price per 1M tokens in `currency` (IRR in Iran). */
  customerPer1M: { input: number | null; output: number | null };
}

export interface AiHealthRow {
  provider: string;
  model: string;
  state: 'ok' | 'cooling' | 'dead';
  failureClass: string | null;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
  updatedAt: string | null;
}

export interface AiHumanAiPlan {
  slug: string;
  name: string;
  localizedNames: Record<string, string | null>;
  aiCreditIrr: number;
}

export interface AiModelsOverview {
  edition: 'iran' | 'international';
  /** IRR in Iran (always shown as Toman), else USD or TRY. */
  currency: string;
  fxUsdToIrr: string | null;
  walletRate: number | null;
  multiplier: string | null;
  priceComplete: boolean;
  aiBillingMode: string | null;
  encryptionAvailable: boolean;
  runtimeConfigured: boolean;
  /** The profile every customer figure uses now (input_tokens, output_tokens). */
  profile: {
    input_tokens: number;
    output_tokens: number;
    /** The profile in use is the saved measurement (switch on, its sample meets the minimum); else the assumed one. */
    measured: boolean;
    /** The assumed profile (5,500 / 900). */
    assumed?: { input_tokens: number; output_tokens: number };
    /** The saved measurement, whether in use or not; null when none is saved. */
    saved?: AiSavedProfile | null;
    windowDays?: number | null;
    measuredAt?: string | null;
    sampleSize?: number | null;
    /** The Super Admin's "Use the measured profile for prices" switch. */
    usedForPublicPrices?: boolean;
    /** What a measurement needs before it can be saved or used. */
    minimum?: AiProfileMinimum;
  };
  /** What the website counts "≈ N conversations" at now (the billing page: the same at the workspace's multiplier and model). */
  publicBasis?: {
    /** One conversation, in the wallet's unit (IRR). */
    costIrr: number;
    /** The same in the edition's currency (IRR in Iran, shown as Toman). */
    customer: number | null;
    /** False while the fixed basis answers (a price, FX or the multiplier missing). */
    followsModel: boolean;
    /** The effective platform default the number follows. */
    model: { provider: string; model: string; displayName: string } | null;
  };
  providers: AiProviderState[];
  models: AiModelRow[];
  routing: AiModelRouting | null;
  health: AiHealthRow[];
  legacy: { provider: string; model: string | null; imported: boolean } | null;
  humanAiPlans: AiHumanAiPlan[];
}

export interface AiProfileMinimum {
  conversations: number;
  workspaces: number;
  /** The largest share of the conversations one workspace may hold (0.25). */
  maxWorkspaceShare: number;
}

export interface AiSavedProfile {
  input_tokens: number;
  output_tokens: number;
  sampleSize: number;
  workspaces: number;
  windowDays: number;
  measuredAt: string | null;
  /** Its sample meets the minimum, so the switch may use it. */
  qualifies: boolean;
}

/** Why a measurement cannot be saved, or null when it can. */
export type AiProfileProblem = 'no_sample' | 'sample_too_small' | 'too_few_workspaces' | 'workspace_dominates';

/** POST /profile/measure: 30 days of agent_turn usage, averaged per conversation. */
export interface AiProfileMeasurement {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  sample_size: number;
  turns: number;
  workspaces?: number;
  largest_workspace_conversations?: number;
  window_days: number;
  from: string;
  to: string;
  truncated: boolean;
}

export interface AiTestResult {
  ok: boolean;
  model: string;
  latencyMs?: number;
  error: string | null;
  code?: string;
}

export class AiModelsApiError extends Error {
  readonly code: string;
  readonly field?: string;
  readonly status: number;
  /** The refusal's own body (e.g. the new measurement of a 409 measurement_changed). */
  readonly body?: Record<string, unknown>;
  constructor(code: string, status: number, field?: string, body?: Record<string, unknown>) {
    super(code);
    this.code = code;
    this.status = status;
    this.field = field;
    this.body = body;
  }
}

const BASE = '/api/admin/ai';

export const AI_MODELS_QUERY_KEY = ['admin-ai-models'] as const;

async function call<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; field?: unknown };
  if (!res.ok) {
    throw new AiModelsApiError(
      typeof body.error === 'string' ? body.error : `http_${res.status}`,
      res.status,
      typeof body.field === 'string' ? body.field : undefined,
      body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined,
    );
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body ?? {}) });
const seg = (s: string) => encodeURIComponent(s);
const modelPath = (provider: string, model: string) => `/models/${seg(provider)}/${seg(model)}`;

export interface AiHealthAlert {
  kind: 'model_dead' | 'auth' | 'quota';
  provider: string;
  model: string;
  until: string | null;
  since: string | null;
  inChain: boolean;
}

export const aiModelsApi = {
  alerts: () => call<{ alerts: AiHealthAlert[] }>('/alerts'),
  overview: () => call<AiModelsOverview>('/overview'),
  saveProvider: (provider: string, input: { enabled?: boolean; apiKey?: string; baseUrl?: string | null; orgId?: string | null }) =>
    call<{ success: true; changed: string[] }>(`/providers/${seg(provider)}`, json('PUT', input)),
  removeProviderKey: (provider: string) => call<{ success: true }>(`/providers/${seg(provider)}/key`, { method: 'DELETE' }),
  testProvider: (provider: string, model?: string) => call<AiTestResult>(`/providers/${seg(provider)}/test`, json('POST', model ? { model } : {})),
  syncProvider: (provider: string) =>
    call<{ success: true; listed: number; added: number; missingFromChain: RouteRef[] }>(`/providers/${seg(provider)}/sync`, json('POST', {})),
  importSuggestions: (provider?: string) => call<{ success: true; added: string[] }>('/models/import-suggestions', json('POST', provider ? { provider } : {})),
  saveModel: (provider: string, model: string, input: {
    displayName?: string | null; selectable?: boolean; workspaceSelectable?: boolean;
    lifecycle?: 'active' | 'deprecated' | 'retired'; capabilities?: ModelCapabilities; create?: boolean;
  }) => call<{ success: true; changed: string[] }>(modelPath(provider, model), json('PUT', input)),
  publishPrice: (provider: string, model: string, input: { input?: string; output?: string; cachedInput?: string; embedding?: string }) =>
    call<{ success: true; rateCardId: string }>(`${modelPath(provider, model)}/price`, json('POST', input)),
  testModel: (provider: string, model: string) => call<AiTestResult>(`${modelPath(provider, model)}/test`, json('POST', {})),
  saveRouting: (input: { chain: RouteRef[]; embedding: RouteRef | null; failover: FailoverBudget }) =>
    call<{ success: true; routing: AiModelRouting; legacyMirror: string }>('/routing', json('PUT', input)),
  testRouting: (chain?: RouteRef[]) =>
    call<{ results: Array<RouteRef & { ok: boolean; latencyMs?: number; error: string | null; code?: string }> }>(
      '/routing/test', json('POST', chain ? { chain } : {})),
  clearHealth: (provider: string, model?: string | null) => call<{ success: true; cleared: number }>('/health/clear', json('POST', { provider, model: model ?? null })),
  /**
   * Without `save`: measures and reports. With it: saves the measurement the
   * Super Admin saw (`to`, the end of its window, and `expect`, its figures);
   * the server measures that window again and saves only the same figures.
   */
  measureProfile: (save?: { to: string; expect: { input_tokens: number; output_tokens: number; sample_size: number } }) => call<{
    measurement: AiProfileMeasurement;
    problem: AiProfileProblem | null;
    saved: boolean;
  }>('/profile/measure', json('POST', save ? { confirm: true, to: save.to, expect: save.expect } : {})),
  setPublicPrices: (enabled: boolean) => call<{ success: true }>('/profile/public-prices', json('PUT', { enabled })),
  importLegacy: () => call<{
    success: true; provider: string; model: string | null; chained: boolean; reason?: string;
    fallbacks?: string[]; skipped?: Array<{ model: string; reason: string }>; field?: string;
  }>('/import-legacy', json('POST', {})),
  removeLegacyKey: () => call<{ success: true; provider: string }>('/legacy/remove-key', json('POST', {})),
};
