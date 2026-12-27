/**
 * The widget's guided flows: each step's text, its choices, and its cards'
 * title, line and picture description. Listed as the editor's draft has them;
 * a visitor on a published revision gets a translation only while the text it
 * was made for is the one shown (`whenOutdated: 'original'`).
 */
import { getServiceClient } from '../../../supabase.js';
import { FLOW_LIMITS, flowChoices, flowStepItemId } from '../../../../shared/widgetFlows.js';
import { readWidgetFlows } from '../../widget/flows/store.js';
import { registerContentKind, type ContentText } from '../registry.js';

registerContentKind({
  id: 'widget_flow',
  screen: () => 'widget?tab=flows',
  async list({ config, workspaceId, itemId }) {
    const flows = await readWidgetFlows(getServiceClient(config), workspaceId);
    const texts = flows.flatMap((flow) => flow.draft.steps.flatMap((step, index): ContentText[] => {
      const item = flowStepItemId(flow.id, step.id);
      const text = (field: string, source: string | undefined, max: number, format: 'label' | 'text', key: string): ContentText[] => (source
        ? [{ itemId: item, field, source, max, format, label: { key: `contentTranslation.fields.${key}`, params: { name: flow.name, step: String(index + 1) } } }] : []);
      return [
        ...text('text', step.text, FLOW_LIMITS.text, 'text', 'flowText'),
        ...(step.type === 'cards' ? step.cards.flatMap((card) => [
          ...text(`t.${card.id}`, card.title, FLOW_LIMITS.cardTitle, 'label', 'flowCardTitle'),
          ...text(`b.${card.id}`, card.body, FLOW_LIMITS.cardBody, 'text', 'flowCardBody'),
          ...text(`a.${card.id}`, card.image_alt, FLOW_LIMITS.imageAlt, 'label', 'flowCardAlt'),
        ]) : []),
        ...flowChoices(step).flatMap((choice) => text(`c.${choice.id}`, choice.label, FLOW_LIMITS.label, 'label', 'flowChoice')),
      ];
    }));
    return { texts: itemId ? texts.filter((t) => t.itemId === itemId) : texts };
  },
});
