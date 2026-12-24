/**
 * What the AI Runtime hands back about tokens, and the output room it asks
 * for (runtime/ai/providers/executor.ts):
 *  - the cached part of a prompt travels to Core, which prices it apart;
 *  - Gemini's thinking models spend maxOutputTokens on hidden thinking first,
 *    as OpenAI's reasoning models do, so they get the same headroom.
 */
import { describe, expect, it } from 'vitest';
import { executeProviderCompletion, reasoningCompletionTokens, usesThinkingBudget } from '../../../runtime/ai/providers/executor.js';
import type { HttpFetch } from '../../../shared/ai/types.js';

const answering = (body: unknown) => {
  const seen: Array<Record<string, unknown>> = [];
  const fetchImpl: HttpFetch = async (_url, init) => {
    seen.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { seen, fetchImpl };
};
const ask = (provider: string, model: string, fetchImpl: HttpFetch) =>
  executeProviderCompletion({ provider, apiKey: 'k', model }, { workspaceId: 'w', prompt: 'hi', maxTokens: 400 }, fetchImpl);

describe('cached prompt tokens', () => {
  it('OpenAI: come back with the usage', async () => {
    const { fetchImpl } = answering({
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 3000, completion_tokens: 100, total_tokens: 3100, prompt_tokens_details: { cached_tokens: 2560 } },
    });
    expect(await ask('openai', 'gpt-6-luna', fetchImpl)).toMatchObject({ promptTokens: 3000, completionTokens: 100, cachedInputTokens: 2560 });
  });

  it('Gemini: come back with the usage, thinking counted as output', async () => {
    const { fetchImpl } = answering({
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 20, thoughtsTokenCount: 800, totalTokenCount: 920 },
    });
    expect(await ask('gemini', 'gemini-2.5-flash', fetchImpl)).toMatchObject({ promptTokens: 100, completionTokens: 820, totalTokens: 920, cachedInputTokens: 60 });
  });

  it('are left out when the provider names none', async () => {
    const { fetchImpl } = answering({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } });
    expect(await ask('openai', 'gpt-4o-mini', fetchImpl)).not.toHaveProperty('cachedInputTokens');
  });
});

describe('Gemini output room', () => {
  const okBody = { candidates: [{ content: { parts: [{ text: 'ok' }] } }] };

  it('a thinking model gets the headroom of a reasoning model', async () => {
    const { seen, fetchImpl } = answering(okBody);
    await ask('gemini', 'gemini-2.5-flash', fetchImpl);
    expect(seen[0].generationConfig).toMatchObject({ maxOutputTokens: reasoningCompletionTokens(400) });
  });

  it('a model that does not think keeps the cap it was given', async () => {
    const { seen, fetchImpl } = answering(okBody);
    await ask('gemini', 'gemini-2.0-flash', fetchImpl);
    expect(seen[0].generationConfig).toMatchObject({ maxOutputTokens: 400 });
  });

  it.each([
    ['gemini-2.5-pro', true], ['models/gemini-2.5-flash-lite', true], ['gemini-3-pro-preview', true], ['gemini-3.5-flash', true],
    ['gemini-10-pro', true], ['gemini-flash-latest', true], ['gemini-pro-latest', true],
    ['gemini-2.0-flash', false], ['gemini-1.5-pro', false], ['gemini-1.5-flash-latest', false], ['gemma-3-27b-it', false], ['', false],
  ])('%s thinks: %s', (model, thinks) => expect(usesThinkingBudget(model)).toBe(thinks));
});
