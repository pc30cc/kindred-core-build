/**
 * What the AI's automations say to visitors, and the questions the widget
 * offers under its greeting. A trigger or a workflow is listed whether it is
 * switched on or not, so that its text can be translated first; the runtime
 * reads the same originals (ai-agent/runtime/automationTexts.ts).
 */
import { certainLanguage } from '../../../../shared/translationLanguage.js';
import { visitorLanguage } from '../../../../shared/visitorLanguages.js';
import { getServiceClient } from '../../../supabase.js';
import { SUGGESTED_QUESTIONS } from '../../ai-agent/ownerText.js';
import { TRIGGER_FIELD, triggerOriginal } from '../../ai-agent/runtime/triggerRuntime.js';
import { workflowTexts } from '../../ai-agent/runtime/workflowSteps.js';
import { wordsByBase, type MapOriginal } from '../originals.js';
import { registerContentKind, type ContentText } from '../registry.js';
import { allRows } from '../store.js';
import { ROW_ID } from './helpCenter.js';

/** An automation's text has no limit of its own; a longer one keeps its length. */
const MAX = 4_000;

/** These texts carry no language: what the words prove, else the workspace's own. */
function automaticText(itemId: string, field: string, original: MapOriginal, label: ContentText['label']): ContentText {
  const sourceLanguage = visitorLanguage(original.sourceLanguage ?? certainLanguage(original.source))?.id;
  return {
    itemId, field, source: original.source, own: wordsByBase(original.own), ...(sourceLanguage ? { sourceLanguage } : {}),
    max: Math.max(MAX, original.source.length), format: 'text', label,
  };
}

registerContentKind({
  id: 'ai_trigger',
  screen: () => 'ai-agent/triggers',
  async list({ config, workspaceId, itemId }) {
    if (itemId && !ROW_ID.test(itemId)) return { texts: [] };
    const rows = await allRows<{ id: string; name: string | null; action_json: Parameters<typeof triggerOriginal>[0] }>('reading message triggers', (from, to) => {
      const query = getServiceClient(config).from('ai_agent_message_triggers').select('id, name, action_json').eq('workspace_id', workspaceId).eq('action_type', 'send_message');
      return (itemId ? query.eq('id', itemId) : query).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
    });
    return {
      texts: rows.flatMap((row) => {
        const original = triggerOriginal(row.action_json);
        return original ? [automaticText(row.id, TRIGGER_FIELD, original, { key: 'contentTranslation.fields.aiTrigger', params: { name: row.name ?? '' } })] : [];
      }),
    };
  },
});

registerContentKind({
  id: 'ai_workflow',
  screen: () => 'ai-agent/workflow',
  async list({ config, workspaceId, itemId }) {
    if (itemId && !ROW_ID.test(itemId)) return { texts: [] };
    const rows = await allRows<{ id: string; name: string | null; steps_json: unknown }>('reading workflows', (from, to) => {
      const query = getServiceClient(config).from('ai_agent_workflows').select('id, name, steps_json').eq('workspace_id', workspaceId).neq('status', 'archived');
      return (itemId ? query.eq('id', itemId) : query).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
    });
    return {
      texts: rows.flatMap((row) => workflowTexts(row.steps_json).map(({ field, stepIndex, original }) => automaticText(
        row.id, field, original, { key: 'contentTranslation.fields.aiWorkflowStep', params: { name: row.name ?? '', step: String(stepIndex + 1) } },
      ))),
    };
  },
});

registerContentKind({
  id: 'ai_question',
  screen: () => 'knowledge-base?tab=qna',
  async list({ config, workspaceId, itemId }) {
    const rows = await allRows<{ id: string; question: string; locale: string | null }>('reading the Q&A', (from, to) => getServiceClient(config)
      .from('ai_agent_qna').select('id, question, locale').eq('workspace_id', workspaceId).eq('enabled', true)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to));
    // Of each language, those the widget offers: a workspace can have thousands that no visitor is shown.
    const counted = new Map<string | null, number>();
    const offered = rows.filter(({ locale }) => {
      const place = (counted.get(locale) ?? 0) + 1;
      counted.set(locale, place);
      return place <= SUGGESTED_QUESTIONS;
    });
    return {
      texts: offered.filter((row) => row.question?.trim() && (!itemId || row.id === itemId)).map((row): ContentText => ({
        itemId: row.id, field: 'question', source: row.question, sourceLanguage: visitorLanguage(row.locale)?.id,
        max: 500, format: 'label', label: { key: 'contentTranslation.fields.aiQuestion' },
      })),
    };
  },
});
