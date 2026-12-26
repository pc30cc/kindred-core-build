/**
 * The language a visitor is shown the widget in, for a request that answers
 * something they read there (a form): decided exactly as
 * GET /api/widget/config decides it, the language the request names standing
 * for the visitor's own pick (`ui_language`). So a text built again here is
 * the text that was on the screen.
 */
import type { Request } from 'express';
import type { ServerConfig } from '../../config.js';
import { CONTENT_TRANSLATION_KEY } from '../../../shared/contentTranslation.js';
import { widgetOfferedLanguages } from '../../../shared/visitorLanguages.js';
import { ownLanguageOf } from '../contentTranslation/languages.js';
import { contentTextsFor, NO_CONTENT_TEXTS, type ContentTexts } from '../contentTranslation/resolve.js';
import { getPlatformAllowedLocales, getPlatformEditionOrNull } from '../platformRegion.js';
import { getWidgetPlatformSnapshot, visitorLanguageOf, visitorLanguagePolicyOf, widgetLocaleFor, type WorkspaceWidgetSnapshot } from './configSnapshot.js';
import { isVisitorLanguageShipped } from './visitorLanguages.js';

/** The request as GET /config would get it from a visitor reading in `language`. */
export function askedIn(req: Request, language: unknown): Request {
  const asked = Object.create(req) as Request;
  Object.defineProperty(asked, 'body', { value: { ui_language: language } });
  Object.defineProperty(asked, 'query', { value: {} });
  return asked;
}

export interface AnswerLanguage {
  id: string;
  /** What a message keeps as `ui_language`: only once the Super Admin has set visitor languages up. */
  uiLanguage?: string;
  /** Every language this widget may have been read in. */
  offered: string[];
  /** The one the workspace writes its own texts in. */
  own: string | null;
}

export async function answerLanguage(config: ServerConfig, req: Request, snap: WorkspaceWidgetSnapshot, asked: unknown): Promise<AnswerLanguage> {
  const [platform, edition, region] = await Promise.all([
    getWidgetPlatformSnapshot(config), getPlatformEditionOrNull(config), getPlatformAllowedLocales(config),
  ]);
  const settings = (snap.settings ?? {}) as { widget_language?: string | null; widget_languages?: unknown; locale?: string | null };
  const chosen = visitorLanguageOf(askedIn(req, asked), settings, platform, edition, snap.entitlements);
  const own = ownLanguageOf(settings.locale, region);
  if (!chosen) return { id: widgetLocaleFor(settings, req.headers['accept-language'], region), offered: [...region], own };
  return { id: chosen.id, uiLanguage: chosen.id, offered: widgetOfferedLanguages(visitorLanguagePolicyOf(platform, edition, snap.entitlements), settings, isVisitorLanguageShipped), own };
}

/** The workspace's published texts in that language, as /config reads them. */
export function answerTexts(config: ServerConfig, workspaceId: string, snap: Pick<WorkspaceWidgetSnapshot, 'entitlements'>, language: string): Promise<ContentTexts> {
  const allowed = snap.entitlements?.features[CONTENT_TRANSLATION_KEY];
  return allowed === false ? Promise.resolve(NO_CONTENT_TEXTS) : contentTextsFor(config, workspaceId, language, { allowed });
}
