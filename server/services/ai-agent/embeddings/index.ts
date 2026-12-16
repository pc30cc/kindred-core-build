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
import { resolveAIRoute } from '../../ai/index.js';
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
    const route = await resolveAIRoute(config, workspaceId);
    const byok = route?.source === 'workspace_byok' ? route.entries[0] : null;
    if (byok) {
      if (!byok.apiKey || !isOpenAICompatible(byok.provider)) return noopEmbeddingProvider;
      return buildOpenAIEmbeddingProvider(config, {
        provider: byok.provider,
        apiKey: byok.apiKey,
        baseUrl: byok.baseUrl,
        model: DEFAULT_EMBEDDING_MODEL,
        orgId: byok.orgId,
        endpointScope: byok.endpointScope,
        dimensions: DEFAULT_DIMENSIONS,
      });
    }
    const platform = await resolvePlatformEmbedding(config).catch(() => null);
    if (platform && isOpenAICompatible(platform.provider)) {
      return buildOpenAIEmbeddingProvider(config, {
        provider: platform.provider,
        apiKey: platform.apiKey,
        baseUrl: platform.baseUrl,
        model: DEFAULT_EMBEDDING_MODEL,
        orgId: platform.orgId,
        endpointScope: 'platform',
        dimensions: DEFAULT_DIMENSIONS,
      });
    }
    const legacy = await readLegacyDefaultProvider(config);
    if (!legacy || !isOpenAICompatible(legacy.provider)) return noopEmbeddingProvider;
    // No endpoint default here: the AI Runtime owns the provider catalog.
    return buildOpenAIEmbeddingProvider(config, {
      provider: legacy.provider,
      apiKey: legacy.apiKey,
      baseUrl: legacy.baseUrl ?? undefined,
      model: DEFAULT_EMBEDDING_MODEL,
      orgId: legacy.orgId ?? undefined,
      endpointScope: 'platform',
      dimensions: DEFAULT_DIMENSIONS,
    });
  } catch (err) {
    console.warn('[ai-agent.embeddings] resolve failed, using noop:', (err as { message?: unknown } | null | undefined)?.message);
    return noopEmbeddingProvider;
  }
}


export function isUsableEmbeddingProvider(p: EmbeddingProvider): boolean {
  return p.name !== 'noop';
}