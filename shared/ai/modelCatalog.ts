/**
 * The AI model catalog's SUGGESTIONS (Super Admin → Providers → AI).
 *
 * Pure data and helpers, no I/O: read by Core (the "Import suggestions"
 * button, the provider cards) and by the panel. It lives in `shared/`
 * because Dockerfile closure forbids server code importing `src/`.
 *
 * SUGGESTIONS ONLY. Nothing here is a live price or a live route:
 *   - a model is routed only once the Super Admin enabled it;
 *   - a price is charged only once the Super Admin confirmed it and it was
 *     published as an `ai_rate_cards` version (ai_publish_rate_card); the
 *     list prices below only pre-fill that form;
 *   - no migration and no server default reads them.
 * Docs: docs/operations/AI_MODELS.md, "Super Admin runbook".
 *
 * ISOLATION: no provider hostname, domain or SDK here
 * (src/test/security/aiProviderIsolation.test.ts). Endpoints belong to the AI
 * Runtime (runtime/ai/providers/catalog.ts).
 */

/** The day the suggested prices below were read from the vendors' own pricing pages. */
export const MODEL_CATALOG_AS_OF = '2026-12-16';

/** What the routing needs to know about a vendor, without naming its endpoint. */
export interface CatalogProviderMeta {
  id: string;
  /** Vendor name, as the vendor writes it (Latin, never translated). */
  label: string;
  /** The runtime has no public default endpoint: the Super Admin must give one. */
  requiresBaseUrl: boolean;
  /** The runtime's embeddings route takes it (OpenAI wire format). */
  embeddings: boolean;
  /** The vendor takes an organisation id. */
  orgId: boolean;
  /** The vendor runs without a key (a self-hosted server). */
  keyOptional: boolean;
  /** Does the runtime honour `jsonMode` / `tools` for this vendor? */
  json: boolean;
  tools: boolean;
}

/**
 * Every vendor the AI Runtime has a handler for (runtime/ai/providers/
 * executor.ts, `providerHandlers`), in the order the Super Admin sees them.
 * src/test/ai/modelCatalog.test.ts keeps it equal to the runtime's list.
 */
export const CATALOG_PROVIDERS: readonly CatalogProviderMeta[] = [
  { id: 'openai', label: 'OpenAI', requiresBaseUrl: false, embeddings: true, orgId: true, keyOptional: false, json: true, tools: true },
  { id: 'anthropic', label: 'Anthropic', requiresBaseUrl: false, embeddings: false, orgId: false, keyOptional: false, json: false, tools: true },
  { id: 'gemini', label: 'Google Gemini', requiresBaseUrl: false, embeddings: false, orgId: false, keyOptional: false, json: true, tools: false },
  { id: 'azure_openai', label: 'Azure OpenAI', requiresBaseUrl: true, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'openrouter', label: 'OpenRouter', requiresBaseUrl: false, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'groq', label: 'Groq', requiresBaseUrl: false, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'together', label: 'Together AI', requiresBaseUrl: false, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'mistral', label: 'Mistral AI', requiresBaseUrl: false, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'deepseek', label: 'DeepSeek', requiresBaseUrl: false, embeddings: true, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'perplexity', label: 'Perplexity', requiresBaseUrl: false, embeddings: false, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'cohere', label: 'Cohere', requiresBaseUrl: true, embeddings: false, orgId: false, keyOptional: false, json: true, tools: true },
  { id: 'ollama', label: 'Ollama', requiresBaseUrl: true, embeddings: true, orgId: false, keyOptional: true, json: true, tools: true },
];

const PROVIDER_BY_ID = new Map(CATALOG_PROVIDERS.map((p) => [p.id, p]));

export function catalogProvider(id: string): CatalogProviderMeta | null {
  return PROVIDER_BY_ID.get(id) ?? null;
}

export function isCatalogProvider(id: unknown): id is string {
  return typeof id === 'string' && PROVIDER_BY_ID.has(id);
}

/** A model's id as its vendor's API takes it: Latin, no spaces, no URL. */
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,159}$/;

export function isValidModelId(id: unknown): id is string {
  return typeof id === 'string' && MODEL_ID_RE.test(id) && !id.includes('//');
}

export type ModelLifecycle = 'active' | 'deprecated' | 'retired';
export type ModelKind = 'chat' | 'embedding';

export interface ModelCapabilities {
  json?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  context_window?: number;
  max_output?: number;
}

/** A suggested list price, USD per 1M tokens (the unit ai_rate_cards stores). */
export interface SuggestedPrice {
  input: string;
  output: string;
  cachedInput?: string;
  /** For an embedding model: the one component it is billed on. */
  embedding?: string;
  asOf: string;
  /** Plain note on the price (a tier, a limit); Latin, never shown as a price. */
  note?: string;
}

export interface CatalogModel {
  provider: string;
  id: string;
  displayName: string;
  kind: ModelKind;
  lifecycle: ModelLifecycle;
  /** The vendor's announced shutdown day (YYYY-MM-DD), when there is one. */
  retiresAt?: string;
  /** The vendor's recommended replacement, when it named one. */
  replacement?: string;
  capabilities: ModelCapabilities;
  price?: SuggestedPrice;
}

const CHAT: ModelCapabilities = { json: true, tools: true };
const REASONING: ModelCapabilities = { json: true, tools: true, reasoning: true };

/**
 * Known models, with the vendor's own Standard list price on MODEL_CATALOG_AS_OF
 * (OpenAI's pricing and deprecations pages, read 2026-12-16). Only models
 * whose price was read are listed: never invent a model or a price. Other
 * vendors' models come from "Sync models" (and OpenRouter's own prices).
 */
export const SUGGESTED_MODELS: readonly CatalogModel[] = [
  {
    provider: 'openai', id: 'gpt-6-luna', displayName: 'GPT-6 Luna', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '0.10', cachedInput: '0.01', output: '0.50', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-5.4-nano', displayName: 'GPT-5.4 nano', kind: 'chat', lifecycle: 'deprecated',
    retiresAt: '2027-04-01', replacement: 'gpt-6-luna',
    capabilities: REASONING, price: { input: '0.20', output: '1.25', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-5.4-mini', displayName: 'GPT-5.4 mini', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '0.75', output: '4.50', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '1.00', output: '5.00', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-6-sol', displayName: 'GPT-6 Sol', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '2.00', output: '10.00', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '2.00', output: '10.00', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-5.4', displayName: 'GPT-5.4', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '2.50', output: '15.00', asOf: MODEL_CATALOG_AS_OF, note: 'prompts under 272K tokens' },
  },
  {
    provider: 'openai', id: 'gpt-5.5', displayName: 'GPT-5.5', kind: 'chat', lifecycle: 'active',
    capabilities: REASONING, price: { input: '5.00', output: '30.00', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-4o-mini', displayName: 'GPT-4o mini', kind: 'chat', lifecycle: 'deprecated',
    retiresAt: '2027-01-14', capabilities: CHAT, price: { input: '0.15', output: '0.60', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    provider: 'openai', id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini', kind: 'chat', lifecycle: 'deprecated',
    retiresAt: '2027-01-14', capabilities: CHAT, price: { input: '0.40', output: '1.60', asOf: MODEL_CATALOG_AS_OF },
  },
  {
    // Retired by OpenAI on 2026-12-16 (the incident that started this
    // catalog); listed so the screen can say so, never routed.
    provider: 'openai', id: 'gpt-5-nano', displayName: 'GPT-5 nano', kind: 'chat', lifecycle: 'retired',
    retiresAt: '2026-12-16', replacement: 'gpt-6-luna', capabilities: REASONING,
  },
  {
    provider: 'openai', id: 'text-embedding-3-small', displayName: 'text-embedding-3-small', kind: 'embedding', lifecycle: 'active',
    capabilities: {}, price: { input: '0', output: '0', embedding: '0.02', asOf: MODEL_CATALOG_AS_OF },
  },
];

export function suggestedModel(provider: string, id: string): CatalogModel | null {
  return SUGGESTED_MODELS.find((m) => m.provider === provider && m.id === id) ?? null;
}

/**
 * The lifecycle a model reads today: a suggestion whose shutdown day has
 * passed reads retired, whatever the row says.
 */
export function effectiveLifecycle(stored: ModelLifecycle, retiresAt: string | undefined, today: string): ModelLifecycle {
  if (stored === 'retired') return 'retired';
  if (retiresAt && retiresAt <= today) return 'retired';
  return stored;
}

/** The embedding model the vector index was built with (1536 dimensions); never failed over. */
export const EMBEDDING_MODEL = 'text-embedding-3-small';

/**
 * Chat or embedding: the index's embedding model is an embedding model on
 * every vendor that serves it (an OpenAI-compatible gateway too), so its
 * price is EMBEDDING_TOKENS wherever it is published; anything else reads as
 * its suggestion says, else chat.
 */
export function modelKindOf(provider: string, id: string): ModelKind {
  if (id === EMBEDDING_MODEL) return 'embedding';
  return suggestedModel(provider, id)?.kind ?? 'chat';
}
