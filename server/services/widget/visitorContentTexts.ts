/**
 * The workspace's published texts for a visitor's request that names its
 * language itself (`?locale=`): the department list, the availability, a
 * smart opening. Apart from contentTexts.ts, which the config snapshot reads,
 * because knowing which languages are offered needs that snapshot.
 */
import type { ServerConfig } from '../../config.js';
import { CONTENT_TRANSLATION_KEY } from '../../../shared/contentTranslation.js';
import { visitorContentLanguage } from '../contentTranslation/languages.js';
import { contentTextsFor, NO_CONTENT_TEXTS, type ContentTexts } from '../contentTranslation/resolve.js';
import type { WidgetEntitlements } from './entitlements.js';

/** Those of a language the widget offers now, else none. `entitlements`: the caller's snapshot, when it has one. Never throws. */
export async function visitorContentTexts(
  config: ServerConfig, workspaceId: string, asked: unknown, entitlements?: Pick<WidgetEntitlements, 'features'> | null,
): Promise<ContentTexts> {
  const allowed = entitlements?.features[CONTENT_TRANSLATION_KEY];
  if (allowed === false) return NO_CONTENT_TEXTS;
  const language = await visitorContentLanguage(config, workspaceId, asked);
  return language ? contentTextsFor(config, workspaceId, language, { allowed }) : NO_CONTENT_TEXTS;
}
