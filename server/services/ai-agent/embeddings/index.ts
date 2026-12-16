/**
 * AI Agent — Embedding provider resolver (docs/operations/AI_MODELS.md,
 * "Embeddings").
 *
 * In order:
 *   1. the workspace's own AI key (BYOK), when it is OpenAI-compatible;
 *   2. the platform's embedding provider, Super Admin → Providers → AI →
 *      Routing (`ai_model_routing.embedding`, migration 307): independent of
 *      the chat chain, so putting a non-OpenAI vendor first in the chain no
 *      longer turns vector search off;
 *   3. the legacy platform default (`default_ai_provider`), when it is
 *      OpenAI-compatible: what every install used before 307;
 *   4. the noop provider — callers fall back to keyword search.
 *
 * Always text-embedding-3-small, 1536 dimensions: the stored vectors and
 * `embedding_model` must match, so an embedding call never fails over to
 * another model.
 */
import type { ServerConfig } from '../../../config.js';
import { resolveAIConfig } from '../../ai/index.js';
import type { RoutedAIConfig } from '../../ai/routing.js';
import { resolvePlatformEmbedding } from '../../ai/catalog.js';
import { readLegacyDefaultProvider } from '../../ai/providerStore.js';
import type { EmbeddingProvider } from './provider.js';
import { noopEmbeddingProvider } from './noop.js';
import { buildOpenAIEmbeddingProvider, isOpenAICompatible } from './openai.js';

export type { EmbeddingProvider } from './provider.js';
export { EMBED_BATCH_SIZE, EMBED_MAX_CHARS, clipForEmbedding } from './provider.js';

const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
const DEFAULT_DIMENSIONS = 1536;

export async function resolveEmbeddingProvider(
  config: ServerConfig,
  workspaceId: string,
): Promise<EmbeddingProvider> {
  try {
    const ai = await resolveAIConfig(config, workspaceId);
    const source = (ai as RoutedAIConfig | null)?.route?.source;
    const fromConfig = (c: { provider: string; apiKey: string; baseUrl?: string; orgId?: string; endpointScope?: 'workspace' | 'platform' }) =>
      buildOpenAIEmbeddingProvider(config, {
        provider: c.provider,
        apiKey: c.apiKey,
        baseUrl: c.baseUrl,
        model: DEFAULT_EMBEDDING_MODEL,
        orgId: c.orgId,
        endpointScope: c.endpointScope,
        dimensions: DEFAULT_DIMENSIONS,
      });
    // 1. The workspace's own key: its embeddings stay on its own account.
    if (source === 'workspace_byok') {
      return ai?.apiKey && isOpenAICompatible(ai.provider) ? fromConfig(ai) : noopEmbeddingProvider;
    }
    // 2. The platform's embedding provider (Super Admin → Providers → AI).
    const platform = await resolvePlatformEmbedding(config).catch(() => null);
    if (platform && isOpenAICompatible(platform.provider)) return fromConfig(platform);
    // 3. The legacy default: the chat route itself while it is the legacy
    //    row, else the row read directly (the chat chain may start with a
    //    vendor that makes no embeddings).
    if (source !== 'platform_chain' && source !== 'workspace_choice') {
      return ai?.apiKey && isOpenAICompatible(ai.provider) ? fromConfig(ai) : noopEmbeddingProvider;
    }
    const legacy = await readLegacyDefaultProvider(config);
    if (!legacy || !isOpenAICompatible(legacy.provider)) return noopEmbeddingProvider;
    // No endpoint default here: the AI Runtime owns the provider catalog.
    return fromConfig({ provider: legacy.provider, apiKey: legacy.apiKey, baseUrl: legacy.baseUrl ?? undefined, orgId: legacy.orgId ?? undefined, endpointScope: 'platform' });
  } catch (err) {
    console.warn('[ai-agent.embeddings] resolve failed, using noop:', (err as { message?: unknown } | null | undefined)?.message);
    return noopEmbeddingProvider;
  }
}


export function isUsableEmbeddingProvider(p: EmbeddingProvider): boolean {
  return p.name !== 'noop';
}