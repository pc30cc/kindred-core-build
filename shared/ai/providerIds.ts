/**
 * AI provider ids the AI Runtime can execute — exactly the keys of the
 * runtime's provider handler table (`runtime/ai/providers/executor.ts`).
 *
 * PURE DATA: ids only, never a hostname, a URL or an SDK name, so Core may
 * import it (src/test/security/aiProviderIsolation.test.ts). A test pins this
 * list to the runtime's handlers, so a vendor added to one side only fails CI.
 */
export const AI_PROVIDER_IDS = [
  'openai',
  'azure_openai',
  'anthropic',
  'gemini',
  'groq',
  'together',
  'mistral',
  'deepseek',
  'perplexity',
  'ollama',
  'openrouter',
  'cohere',
] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export function isKnownAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}
