/**
 * What the answer tests replace around the turn world (turnWorld.ts), as
 * factories for vi.mock, which has to stand in the test file itself. The
 * feature is on: the plan allows it and every visitor language is Published.
 */
import { VISITOR_LANGUAGE_IDS } from '../../../../shared/visitorLanguages';
import type { FakeModel, ModelRequest, TurnWorld } from './turnWorld';

/** `plan`: every key of the plan, or the keys it lacks. `published`: empty = every visitor language. */
export interface Held { world: TurnWorld; plan: boolean | { without: readonly string[] }; published: readonly string[]; edition?: 'iran' }

type Original = () => Promise<object>;
const later = (of: () => Record<string, unknown>) => new Proxy({}, {
  get: (_t, key) => (key === 'then' ? undefined : (...args: unknown[]) => (of()[key as string] as (...a: unknown[]) => unknown)(...args)),
}) as Record<string, never>;

export const ai = (w: Held) => {
  const said = later(() => w.world.ai);
  return {
    resolveAIConfig: said.resolveAIConfig,
    executeAICompletion: async (config: unknown, request: unknown) => (said.executeAICompletion as (...a: unknown[]) => unknown)(config, null, request),
    executeAICompletionWithConfig: said.executeAICompletionWithConfig,
  };
};
export const embeddings = async (w: Held, original: Original) => ({
  ...(await original()),
  resolveEmbeddingProvider: async () => (w.world.vectors ? w.world.embeddings : { name: 'noop', model: 'noop', dimensions: 0, embedTexts: async () => [] }),
});
export const billing = async (w: Held, original: Original) => {
  const run = later(() => w.world.billing);
  return { ...(await original()), beginAiRunGuarded: run.beginAiRunGuarded, settleAiRun: run.settleAiRun, failAiRun: run.failAiRun };
};
export const settings = async (w: Held, original: Original) => ({ ...(await original()), getOrCreateSettings: async () => w.world.settings });
export const region = async (w: Held, original: Original) => ({
  ...(await original()), getPlatformAllowedLocales: async () => w.world.platformLocales, getPlatformEditionOrNull: async () => w.edition ?? 'international',
});
export const plan = async (w: Held, original: Original) => ({
  ...(await original()),
  checkEntitlementFromDB: async (_u: unknown, _k: unknown, _ws: unknown, key: string) => (w.plan === true || (w.plan && !w.plan.without.includes(key)) ? { allowed: true } : { allowed: false, reason: 'not_in_plan', plan: 'startup' }),
  checkModuleAccess: async () => ({ allowed: true }),
});
export const published = async (w: Held, original: Original) => ({
  ...(await original()), getWidgetPlatformSnapshot: async () => ({}),
  editionVisitorLanguagePolicy: () => ({ enabled: w.published.length ? [...w.published] : [...VISITOR_LANGUAGE_IDS], fallback: null }),
});

export const reads = (r: ModelRequest) => r.requestId?.endsWith(':understand') === true;
export const corrects = (r: ModelRequest) => r.requestId?.endsWith(':facts') === true || r.prompt.includes('your previous reply to this message was NOT sent');

/** A model that reads the message as `read` says (or fails), answers `first`, and writes `second` when it is corrected. */
export function modelThat(read: Record<string, unknown> | 'fails', first: string, second?: string | 'fails'): FakeModel {
  return (r) => {
    const say = reads(r) ? read : corrects(r) ? second ?? 'fails' : first;
    if (say === 'fails') throw new Error('provider down');
    return typeof say === 'string' ? say : JSON.stringify(say);
  };
}

export const control = (text: string, block: Record<string, unknown>) => `${text}\n<ai_control>${JSON.stringify(block)}</ai_control>`;
