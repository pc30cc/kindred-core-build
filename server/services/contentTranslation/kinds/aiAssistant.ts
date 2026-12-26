/** What the AI assistant's settings say to visitors with the widget's settings: the line above the form after a handoff. */
import { getServiceClient } from '../../../supabase.js';
import { originalOf, wordsByBase } from '../originals.js';
import { registerContentKind } from '../registry.js';
import { workspaceLanguage } from './chatWidget.js';

registerContentKind({
  id: 'ai_text',
  screen: () => 'ai-agent/behavior',
  async list({ config, workspaceId }) {
    const [{ data, error }, language] = await Promise.all([
      getServiceClient(config).from('ai_agent_settings').select('handoff_prechat_message_localized').eq('workspace_id', workspaceId).maybeSingle(),
      workspaceLanguage(config, workspaceId),
    ]);
    if (error) throw new Error(`reading the AI assistant's settings: ${error.message}`);
    const original = originalOf((data as { handoff_prechat_message_localized?: unknown } | null)?.handoff_prechat_message_localized, [language]);
    return {
      texts: original ? [{ itemId: '', field: 'handoff_prechat', ...original, own: wordsByBase(original.own), max: 1_000, format: 'text', label: { key: 'contentTranslation.fields.handoffPrechat' } }] : [],
    };
  },
});
