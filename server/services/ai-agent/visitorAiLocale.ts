/**
 * The language an AI text outside a turn (its greeting, the suggested
 * questions) is written in for the visitor who asks: the one their page says,
 * when the AI answers in it (docs/visitor-widget/P2E.md §7), else the region's
 * language as before (configSnapshot.ts visitorTextLocale).
 */
import type { ServerConfig } from '../../config.js';
import { resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { getPlatformAllowedLocales } from '../platformRegion.js';
import { visitorTextLocale } from '../widget/configSnapshot.js';
import { resolveAnswerLanguages } from './answerLanguages.js';
import { visitorAllowList } from './replyLanguage.js';
import { getOrCreateSettings } from './settings.js';

/** The registry's id of `requested` when the AI answers this workspace's visitors in it beyond today's languages, else null. Never throws. */
async function answeredIn(config: ServerConfig, workspaceId: string, requested: unknown): Promise<string | null> {
  const id = resolveVisitorLanguage(requested);
  if (!id) return null;
  try {
    const platform = await getPlatformAllowedLocales(config);
    if (platform.includes(id)) return null;
    const settings = await getOrCreateSettings(config, workspaceId);
    const { languages, effective } = await resolveAnswerLanguages(
      config, workspaceId, settings, visitorAllowList(settings.allowed_locales, platform),
    );
    return effective && languages.includes(id) ? id : null;
  } catch (err) {
    console.warn('[ai-agent] answer languages unreadable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function visitorAiLocale(
  config: ServerConfig, workspaceId: string, requested: unknown, acceptLanguage: unknown,
): Promise<string | null> {
  return await answeredIn(config, workspaceId, requested) ?? visitorTextLocale(config, workspaceId, requested, acceptLanguage);
}
