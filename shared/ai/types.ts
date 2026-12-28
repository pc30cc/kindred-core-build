/**
 * AI provider contract types.
 *
 * PURE TYPES ONLY — importing this file never pulls provider networking into
 * a process. Core, the AI Runtime and the workers all speak these shapes.
 */

/** Minimal fetch contract (the runtime injects an SSRF-safe transport for tests). */
export type HttpFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface AIConfig {
  provider: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  temperature?: number;
  baseUrl?: string;
  orgId?: string;
  /**
   * Who supplied `baseUrl`. Set ONLY by Core's resolver (never read from the
   * stored provider config JSON): 'platform' = the operator's platform default
   * (app_runtime_config, platform admins only); 'workspace' — or missing — =
   * tenant-supplied, which the AI Runtime restricts to public https hosts
   * (plus the operator's AI_PROVIDER_PRIVATE_HOSTS allow-list).
   */
  endpointScope?: 'workspace' | 'platform';
}

export interface AIRequest {
  workspaceId: string;
  prompt: string;
  systemPrompt?: string;
  /**
   * Prior conversation turns, oldest first, WITHOUT the current message
   * (which stays in `prompt`).
   */
  messages?: { role: 'user' | 'assistant'; content: string }[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /**
   * AI billing — business identity of a STANDALONE call (no caller Run).
   * Lets a direct flow (assistant description, playground, test harness)
   * open a meaningful, idempotent Run of its own instead of
   * an anonymous one.
   */
  billing?: {
    entryPoint: string;
    operationKey?: string;
    conversationId?: string | null;
    channel?: string | null;
  };
  /**
   * Failover budget class (Core only; the runtime ignores it). Unset, Core
   * derives it from `billing.entryPoint`: background callers get a longer
   * deadline and one more attempt (docs/operations/AI_MODELS.md).
   */
  latencyClass?: 'interactive' | 'background';
  /**
   * A tighter failover budget for this one call (Core only; never sent to the
   * runtime): each value lowers the route's own and never raises it.
   */
  budget?: { deadlineMs: number; maxAttempts: number };
  /** Force JSON object response (OpenAI/compatible: response_format json_object). */
  jsonMode?: boolean;
  /** Optional OpenAI-compatible function tools for structured output. */
  tools?: unknown[];
  toolChoice?: unknown;
  /**
   * Stable id for ONE logical AI execution. Core mints it; transport-level
   * retries/replays of the same logical request reuse it so usage accounting
   * and credit consumption stay single-shot. Provider-internal retries inside
   * the runtime are part of the same logical execution and never change it.
   */
  requestId?: string;
}

/** A model-emitted tool call, normalized across providers. */
export interface AIToolCall {
  id?: string;
  name: string;
  /** Raw JSON argument string exactly as the model emitted it. */
  arguments: string;
}

/**
 * Why generation stopped, normalized: 'stop' | 'length' | 'tool_calls' |
 * 'content_filter' | 'other'. Providers' native values are mapped, unknown
 * values collapse to 'other'.
 */
export type AIFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other';

export interface AIResponse {
  text: string;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Of promptTokens, those the provider served from its cache (absent: none, or an older runtime). */
  cachedInputTokens?: number;
  latencyMs: number;
  /**
   * Model-emitted tool calls, normalized. The AI Runtime NEVER executes an
   * application/business tool — it only reports what the model asked for.
   * Authorization and execution stay in Core.
   */
  toolCalls?: AIToolCall[];
  finishReason?: AIFinishReason;
  /** Echo of AIRequest.requestId, for correlating one logical execution. */
  requestId?: string;
  /**
   * The model id the provider reported (e.g. a dated snapshot), for logs
   * only. `model` stays the requested id: it is the rate-card key.
   */
  providerModel?: string;
}

/** One entry of a provider's model list (`POST /internal/ai/models`). */
export interface AIModelInfo {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutput?: number;
  /** 'chat' | 'embedding' | 'other', guessed from the provider's metadata. */
  kind?: 'chat' | 'embedding' | 'other';
  /** List price in USD per 1M tokens, when the provider publishes one (OpenRouter). */
  pricing?: { inputPerMTokUsd?: number; outputPerMTokUsd?: number };
}


export interface JsonResponse {
  ok: boolean;
  status: number;
  statusText: string;
  data: unknown;
}

export interface AIConnectionTestResult {
  success: boolean;
  latencyMs: number;
  model: string;
  error?: string;
}
