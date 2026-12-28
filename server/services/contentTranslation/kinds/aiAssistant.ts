/**
 * What the AI assistant says to visitors in the owner's words
 * (docs/visitor-widget/P2E.md §9): its greeting, the line of a handoff, the
 * line above the form after one, and what it says when it does not know.
 * Whoever answers a visitor asks for them by these fields
 * (services/ai-agent/ownerText.ts, and the widget's settings for
 * `handoff_prechat`). What the owner did not write is not listed: visitors
 * read the built-in line of their own language then.
 */
import { DEFAULT_AI_FALLBACK_MESSAGE } from '../../../../shared/systemMessages.js';
import { getServiceClient } from '../../../supabase.js';
import { originalOf, wordsByBase, type MapOriginal } from '../originals.js';
import { registerContentKind, type ContentText } from '../registry.js';
import { workspaceLanguage } from './chatWidget.js';

const COLUMNS = 'intro_message, intro_message_localized, handoff_message_localized, handoff_prechat_message_localized, fallback_message';
/** As the settings' own route holds them (routes/ai-agent/assistant.ts updateSchema). */
const MAX = { message: 1_000, fallback: 500 };

interface AiTexts {
  intro_message?: string | null;
  intro_message_localized?: unknown;
  handoff_message_localized?: unknown;
  handoff_prechat_message_localized?: unknown;
  fallback_message?: string | null;
}

/** The owner's own hand-over line: the column's English default is nobody's. */
const ownFallback = (text: string | null | undefined): string | null => (text?.trim() === DEFAULT_AI_FALLBACK_MESSAGE ? null : text ?? null);

registerContentKind({
  id: 'ai_text',
  screen: () => 'ai-agent/behavior',
  async list({ config, workspaceId }) {
    const [{ data, error }, language] = await Promise.all([
      getServiceClient(config).from('ai_agent_settings').select(COLUMNS).eq('workspace_id', workspaceId).maybeSingle(),
      workspaceLanguage(config, workspaceId),
    ]);
    if (error) throw new Error(`reading the AI assistant's settings: ${error.message}`);
    const row = (data ?? {}) as AiTexts;
    const texts: ContentText[] = [];
    const add = (field: string, label: string, max: number, original: MapOriginal | null) => {
      if (original) texts.push({ itemId: '', field, ...original, own: wordsByBase(original.own), max, format: 'text', label: { key: `contentTranslation.fields.${label}` } });
    };
    add('intro', 'intro', MAX.message, originalOf(row.intro_message_localized, [language], row.intro_message));
    add('handoff', 'handoff', MAX.message, originalOf(row.handoff_message_localized, [language]));
    add('handoff_prechat', 'handoffPrechat', MAX.message, originalOf(row.handoff_prechat_message_localized, [language]));
    add('fallback', 'fallback', MAX.fallback, originalOf(null, [], ownFallback(row.fallback_message)));
    return { texts };
  },
});
