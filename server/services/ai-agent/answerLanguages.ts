/**
 * The languages this workspace's AI answers visitors in (plan key
 * `ai_multilingual_answers`, migration 449e). The rule is
 * shared/aiAnswerLanguages.ts; this file reads what it needs, cheapest first:
 * the switch is on the settings row the caller already has, so a workspace
 * that never turned it on costs no read at all, and one whose plan lacks the
 * key only the plan's (cached 60 s).
 *
 * Anything that cannot be read is off: today's languages, today's turn.
 */
import type { ServerConfig } from '../../config.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { getPlatformEdition, getPlatformEditionOrNull } from '../platformRegion.js';
import {
  AI_MULTILINGUAL_ANSWERS_KEY, aiAnswerLanguages, aiMultilingualEffective, aiMultilingualPlanAllows,
} from '../../../shared/aiAnswerLanguages.js';
import { isPackLanguage } from '../../../shared/visitorLanguages.js';
import type { TurnUnderstanding } from '../../../shared/answerLanguage.js';
import type { AgentSettings } from './settings.js';

export interface AnswerLanguages {
  /** What the AI may write to a visitor in; `today` itself while the feature does nothing. */
  languages: readonly string[];
  /** A language beyond today's is in it. False: the turn is today's, to the byte. */
  effective: boolean;
}

/**
 * What a turn knows while the feature is effective
 * (ContextStageResult.multilingual); null is today's turn. Every stage that
 * does something new asks for this and nothing else.
 */
export interface MultilingualTurn {
  /** What the AI may answer in; the turn's `locale` is one of them. */
  languages: readonly string[];
  /** The answer's language is one the hand-written rules do not know (shared/answerLanguage.ts RULED_LANGUAGES). */
  beyondRules: boolean;
  understanding: TurnUnderstanding;
  /** The languages the workspace's knowledge is written in. */
  knowledgeLanguages: readonly string[];
}

/** Whether the workspace's plan has the key. An unreadable plan is off. */
export async function planAllowsMultilingualAnswers(config: ServerConfig, workspaceId: string): Promise<boolean> {
  try {
    const plan = await checkEntitlementFromDB(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      AI_MULTILINGUAL_ANSWERS_KEY,
      { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
    );
    if (isUnreadableEntitlementReason(plan.reason) || plan.plan === 'error') return false;
    return aiMultilingualPlanAllows(plan.allowed === true);
  } catch {
    return false;
  }
}

/**
 * The languages Published for visitors in this platform's edition whose words
 * this server has. Not the widget's own test (isVisitorLanguageShipped): that
 * one also asks whether the widget's files are built, which an answer does not
 * need and a process that never served a widget does not know.
 */
const withWords = async (enabled: readonly string[]): Promise<string[]> => {
  const { visitorPackWords } = await import('../widget/visitorLanguages.js');
  return enabled.filter((id) => !isPackLanguage(id) || !!visitorPackWords(id, 'ai'));
};

/** For a turn: from the widget's platform snapshot (cached), none when it cannot be read. */
export async function publishedVisitorLanguages(config: ServerConfig): Promise<string[]> {
  try {
    // Read only where the feature is on: the widget's snapshot is no part of an ordinary turn.
    const [{ getWidgetPlatformSnapshot, editionVisitorLanguagePolicy }, edition] = await Promise.all([
      import('../widget/configSnapshot.js'), getPlatformEditionOrNull(config),
    ]);
    return await withWords(editionVisitorLanguagePolicy(await getWidgetPlatformSnapshot(config), edition).enabled);
  } catch (err) {
    console.warn('[ai-agent] published languages unreadable, answering in today\'s:', err instanceof Error ? err.message : String(err));
    return [];
  }
}

/** For the panel's card and what a save is held to: read fresh. Throws when unreadable. */
export async function publishedVisitorLanguagesNow(config: ServerConfig): Promise<string[]> {
  const { readEditionVisitorLanguages } = await import('../widget/visitorLanguages.js');
  return withWords((await readEditionVisitorLanguages(config, await getPlatformEdition(config))).policy.enabled);
}

/** `today`: visitorAllowList(settings.allowed_locales, platform's). Never throws. */
export async function resolveAnswerLanguages(
  config: ServerConfig,
  workspaceId: string,
  settings: Pick<AgentSettings, 'multilingual_answers' | 'answer_languages'>,
  today: readonly string[],
): Promise<AnswerLanguages> {
  if (settings.multilingual_answers !== true) return { languages: today, effective: false };
  if (!(await planAllowsMultilingualAnswers(config, workspaceId))) return { languages: today, effective: false };
  const languages = aiAnswerLanguages({
    planValue: true, switchOn: true, chosen: settings.answer_languages, published: await publishedVisitorLanguages(config), today,
  });
  return { languages, effective: aiMultilingualEffective(languages, today) };
}
