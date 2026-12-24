/**
 * Provider response parsers — pure functions, no I/O.
 *
 * Each provider gets a narrow contract covering ONLY the fields consumed by
 * this codebase. Parsing stays tolerant of malformed payloads.
 */

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

/** A provider says what is wrong in the first lines; what follows is not read. */
const MAX_ERROR_MESSAGE_CHARS = 4_000;

/**
 * Error envelope shared in shape (not in type) by all three providers:
 * `{ error: { message: string } }`. Only `error.message` is consumed.
 */
export function readProviderErrorMessage(value: unknown): string | undefined {
  return asString(asRecord(asRecord(value)?.error)?.message)?.slice(0, MAX_ERROR_MESSAGE_CHARS);
}

/**
 * What only Gemini's `error.details` tell: the reason of a rejected key (its
 * `status` is that of any invalid argument) and the id of a limit per day
 * (its `status` is that of a limit per minute).
 */
function readGeminiErrorDetail(details: unknown): string | undefined {
  for (const entry of asArray(details) || []) {
    const detail = asRecord(entry);
    if (detail?.reason === 'API_KEY_INVALID') return detail.reason;
    for (const violation of asArray(detail?.violations) || []) {
      const quotaId = asString(asRecord(violation)?.quotaId);
      if (quotaId && /per_?day/i.test(quotaId)) return quotaId;
    }
  }
  return undefined;
}

/**
 * The provider's own error code, as a string: OpenAI `error.code` (else
 * `error.type`), Anthropic `error.type`, Gemini `error.status` (its numeric
 * `error.code` is the HTTP status and is skipped) unless its details say more.
 */
export function readProviderErrorCode(value: unknown): string | undefined {
  const err = asRecord(asRecord(value)?.error);
  if (!err) return undefined;
  return readGeminiErrorDetail(err.details) || asString(err.code) || asString(err.status) || asString(err.type) || undefined;
}

/** OpenAI's `error.param` (the request field a 400 is about), when present. */
export function readProviderErrorParam(value: unknown): string | undefined {
  return asString(asRecord(asRecord(value)?.error)?.param);
}

/** The model id a provider reports on a success body (`model`, Gemini `modelVersion`). */
export function readProviderModel(value: unknown): string | undefined {
  const data = asRecord(value);
  return asString(data?.model) || asString(data?.modelVersion) || undefined;
}

/** Normalized tool call (mirrors AIToolCall in shared/ai/types.ts). */
export interface ParsedToolCall {
  id?: string;
  name: string;
  arguments: string;
}

export type ParsedFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other';

/** Maps a provider's native stop reason onto the normalized set. */
export function normalizeFinishReason(raw: unknown, hasToolCalls = false): ParsedFinishReason | undefined {
  const value = typeof raw === 'string' ? raw.toLowerCase() : undefined;
  if (!value) return hasToolCalls ? 'tool_calls' : undefined;
  switch (value) {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
      return hasToolCalls ? 'tool_calls' : 'stop';
    case 'length':
    case 'max_tokens':
      return 'length';
    case 'tool_calls':
    case 'tool_use':
    case 'function_call':
      return 'tool_calls';
    case 'content_filter':
    case 'safety':
    case 'blocklist':
    case 'prohibited_content':
      return 'content_filter';
    default:
      return hasToolCalls ? 'tool_calls' : 'other';
  }
}

interface ProviderUsage {
  /** The whole prompt, its cached part included. */
  promptTokens: number;
  /** Everything billed as output, hidden reasoning included. */
  completionTokens: number;
  totalTokens: number;
  /** Of promptTokens, those the provider served from its cache (priced apart); absent when none. */
  cachedInputTokens?: number;
}

function cachedPart(value: unknown): Pick<ProviderUsage, 'cachedInputTokens'> {
  const cached = asNumber(value) || 0;
  return cached > 0 ? { cachedInputTokens: cached } : {};
}

/** OpenAI (and OpenAI-compatible) `POST /chat/completions` success body. */
export interface OpenAIChatCompletion {
  text: string;
  usage: ProviderUsage;
  toolCalls?: ParsedToolCall[];
  finishReason?: ParsedFinishReason;
}

export function parseOpenAIChatCompletion(value: unknown): OpenAIChatCompletion {
  const data = asRecord(value);
  const choice = asRecord(asArray(data?.choices)?.[0]);
  const message = asRecord(choice?.message);
  const rawToolCalls = asArray(message?.tool_calls) || [];
  const toolCalls: ParsedToolCall[] = rawToolCalls
    .map((entry): ParsedToolCall | undefined => {
      const call = asRecord(entry);
      const fn = asRecord(call?.function);
      const name = asString(fn?.name);
      if (!name) return undefined;
      return { id: asString(call?.id), name, arguments: asString(fn?.arguments) || '' };
    })
    .filter((c): c is ParsedToolCall => Boolean(c));
  const toolArgs = toolCalls[0]?.arguments;
  const usage = asRecord(data?.usage);

  return {
    // Tool arguments win over content; `content` is null on tool calls and
    // absent on malformed bodies.
    text: toolArgs || asString(message?.content) || '',
    ...(toolCalls.length ? { toolCalls } : {}),
    finishReason: normalizeFinishReason(choice?.finish_reason, toolCalls.length > 0),
    usage: {
      promptTokens: asNumber(usage?.prompt_tokens) || 0,
      completionTokens: asNumber(usage?.completion_tokens) || 0,
      totalTokens: asNumber(usage?.total_tokens) || 0,
      // DeepSeek names it on its own (hit + miss = prompt_tokens).
      ...cachedPart(asRecord(usage?.prompt_tokens_details)?.cached_tokens ?? usage?.prompt_cache_hit_tokens),
    },
  };
}

/** Anthropic `POST /v1/messages` success body. */
export interface AnthropicMessage {
  text: string;
  usage: ProviderUsage;
  toolCalls?: ParsedToolCall[];
  finishReason?: ParsedFinishReason;
}

export function parseAnthropicMessage(value: unknown): AnthropicMessage {
  const data = asRecord(value);
  // Only the FIRST content block is read, and only its `text` field.
  const blocks = asArray(data?.content) || [];
  const firstBlock = asRecord(blocks[0]);
  const toolCalls: ParsedToolCall[] = blocks
    .map((entry): ParsedToolCall | undefined => {
      const block = asRecord(entry);
      if (asString(block?.type) !== 'tool_use') return undefined;
      const name = asString(block?.name);
      if (!name) return undefined;
      return {
        id: asString(block?.id),
        name,
        arguments: block?.input === undefined ? '' : JSON.stringify(block.input),
      };
    })
    .filter((c): c is ParsedToolCall => Boolean(c));
  const usage = asRecord(data?.usage);
  const inputTokens = asNumber(usage?.input_tokens) || 0;
  const outputTokens = asNumber(usage?.output_tokens) || 0;

  return {
    text: asString(firstBlock?.text) || '',
    ...(toolCalls.length ? { toolCalls } : {}),
    finishReason: normalizeFinishReason(data?.stop_reason, toolCalls.length > 0),
    usage: {
      promptTokens: inputTokens,
      completionTokens: outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
  };
}

/** Gemini `:generateContent` success body. */
export interface GeminiGenerateContent {
  text: string;
  usage: ProviderUsage;
  toolCalls?: ParsedToolCall[];
  finishReason?: ParsedFinishReason;
}

export function parseGeminiGenerateContent(value: unknown): GeminiGenerateContent {
  const data = asRecord(value);
  const candidate = asRecord(asArray(data?.candidates)?.[0]);
  const parts = asArray(asRecord(candidate?.content)?.parts);
  const firstPart = asRecord(parts?.[0]);
  const toolCalls: ParsedToolCall[] = (parts || [])
    .map((entry) => {
      const call = asRecord(asRecord(entry)?.functionCall);
      const name = asString(call?.name);
      if (!name) return undefined;
      return { name, arguments: call?.args === undefined ? '' : JSON.stringify(call.args) };
    })
    .filter((c): c is ParsedToolCall => Boolean(c));
  const meta = asRecord(data?.usageMetadata);

  return {
    text: asString(firstPart?.text) || '',
    ...(toolCalls.length ? { toolCalls } : {}),
    finishReason: normalizeFinishReason(candidate?.finishReason, toolCalls.length > 0),
    usage: {
      promptTokens: asNumber(meta?.promptTokenCount) || 0,
      // Gemini counts thinking apart from the answer and bills both as output.
      completionTokens: (asNumber(meta?.candidatesTokenCount) || 0) + (asNumber(meta?.thoughtsTokenCount) || 0),
      totalTokens: asNumber(meta?.totalTokenCount) || 0,
      ...cachedPart(meta?.cachedContentTokenCount),
    },
  };
}
