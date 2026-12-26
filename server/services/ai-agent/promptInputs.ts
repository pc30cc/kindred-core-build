/**
 * AI Agent — what the workspace itself puts into the system prompt of an
 * answer: its name, its tone and lists, its guidance rules, its pages, its
 * hand-over wording, and the topic the message is about.
 *
 * A visitor's turn has all of it read already (engine/generationStage.ts).
 * The prompts made outside the engine (the Playground, the test cases, the
 * operator's draft) read it here, so that an owner tests the assistant their
 * visitors get.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { AgentSettings } from './settings.js';
import type { BuildSystemPromptOptions } from './prompt.js';
import { detectInputLanguage } from './language.js';
import type { MultilingualTurn } from './answerLanguages.js';
import { textForRules } from './messageLanguage.js';
import { visitorAllowList } from './replyLanguage.js';
import { getPlatformAllowedLocales } from '../platformRegion.js';
import { loadAiAgentRuntimeConfig, type ExtendedInstructions, type GuidanceRule } from './runtimeConfig.js';
import { detectTopics, topicEvidence } from './topics/detector.js';
import { loadWorkspaceContext, type WorkspaceContext } from './workspaceContext.js';

export function workspacePromptOptions(workspace: {
  settings: AgentSettings;
  /** The language of the reply. */
  locale: string;
  inputLanguage?: string;
  name: string | null;
  pages: WorkspaceContext | null;
  runtime: { guidanceRules?: GuidanceRule[]; instructions?: ExtendedInstructions } | null;
  topicSlug: string | null;
}): BuildSystemPromptOptions {
  const { settings, locale, pages, runtime } = workspace;
  return {
    responseLanguage: locale,
    inputLanguage: workspace.inputLanguage,
    businessName: workspace.name,
    handoffGuidance: (settings.handoff_message_localized || {})[locale] || settings.fallback_message || null,
    workspaceLinks: pages ? {
      pricing: pages.pricingUrl,
      contact: pages.contactUrl,
      help: pages.helpUrl,
      domain: pages.domain,
    } : undefined,
    // The instructions as just read with the settings, not the runtime
    // config's copy, which is cached for 30 s: a saved tone or list applies
    // at once.
    extendedInstructions: (settings.instructions as ExtendedInstructions | undefined) || runtime?.instructions,
    guidanceRules: runtime?.guidanceRules,
    topicSlug: workspace.topicSlug,
  };
}

export interface PromptInputs {
  promptOptions: BuildSystemPromptOptions;
  /** The message matched one of the workspace's topics (retrievalDecision.ts). */
  topicMatched: boolean;
}

/** The same for a message outside a conversation. What cannot be read is left out, as in a visitor's turn. */
export async function loadPromptInputs(
  config: ServerConfig,
  input: { workspaceId: string; settings: AgentSettings; message: string; locale: string; multilingual?: MultilingualTurn | null },
): Promise<PromptInputs> {
  const { workspaceId, settings, message, locale } = input;
  const readName = async () => {
    const { data } = await getServiceClient(config).from('workspaces').select('name').eq('id', workspaceId).maybeSingle();
    return ((data as { name?: string | null } | null)?.name || '').trim() || null;
  };
  const [runtime, name, pages, platformLocales] = await Promise.all([
    loadAiAgentRuntimeConfig(config, workspaceId).catch(() => null),
    readName().catch(() => null),
    loadWorkspaceContext(config, workspaceId).catch(() => null),
    getPlatformAllowedLocales(config),
  ]);
  const allowedLocales = visitorAllowList(settings.allowed_locales, platformLocales);
  const topics = topicEvidence(detectTopics(textForRules(message, input.multilingual), runtime?.topics || [], allowedLocales).detectedTopics);
  return {
    promptOptions: {
      ...workspacePromptOptions({
        settings, locale, name, pages, runtime, topicSlug: topics[0]?.slug || null,
        inputLanguage: input.multilingual?.understanding.language ?? detectInputLanguage(message, { allowedLocales }),
      }),
      ...(input.multilingual ? { multilingual: true } : {}),
    },
    topicMatched: topics.length > 0,
  };
}
