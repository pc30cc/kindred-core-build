/**
 * What a visitor and the team are given of a guided flow and of a way through
 * it: the words in the reader's language, the pictures' addresses, and only
 * the articles that can be read now.
 */
import type { ServerConfig } from '../../../config.js';
import type { WorkspaceWidgetSnapshot } from '../configSnapshot.js';
import {
  canGoBack, flowArticleSlugs, flowBlocks, flowStep, flowStepItemId, type FlowDocument, type FlowPath, type FlowState, type FlowViewContext,
} from '../../../../shared/widgetFlows.js';
import { publishedItemTexts } from '../../contentTranslation/resolve.js';
import { answerTexts } from '../answerLanguage.js';
import { flowImageUrls } from './images.js';
import { readableArticles } from './references.js';
import type { FlowRun } from './runs.js';
import type { FlowScene } from './world.js';

export interface FlowTexts {
  text: NonNullable<FlowViewContext['text']>;
  /** A department's own name in that language. */
  department(id: string, name: string): string;
}

/** The flow's published translations, each only while it says what this revision says. */
export async function flowTexts(
  config: ServerConfig, snap: WorkspaceWidgetSnapshot, workspaceId: string, flow: { flowId: string; doc: FlowDocument }, language: string,
): Promise<FlowTexts> {
  const [own, others] = await Promise.all([
    publishedItemTexts(config, { workspaceId, language, kind: 'widget_flow', itemIds: flow.doc.steps.map((s) => flowStepItemId(flow.flowId, s.id)) }),
    flow.doc.steps.some((s) => s.type === 'department') ? answerTexts(config, workspaceId, snap, language) : null,
  ]);
  return {
    text: (item, field, original) => own.text('widget_flow', item, field, original),
    department: (id, name) => others?.text('department', id, 'name', name) ?? name,
  };
}

/** The path with each department's name as it is read in that language. */
export const pathIn = (texts: FlowTexts, path: FlowPath): FlowPath =>
  path.map((entry) => ('department' in entry && entry.department && entry.name ? { ...entry, name: texts.department(entry.department, entry.name) } : entry));

export async function flowStateOf(scene: FlowScene, run: FlowRun): Promise<FlowState> {
  const { doc, flowId, ask } = scene;
  const { config, workspaceId } = scene.visitor;
  const [texts, images, articles] = await Promise.all([
    flowTexts(config, ask.snap, workspaceId, scene, ask.language.id),
    flowImageUrls(config, workspaceId, doc),
    readableArticles(config, workspaceId, flowArticleSlugs(doc)),
  ]);
  const step = flowStep(doc, run.node);
  const asks = run.status === 'active' && !run.outcome && step?.type === 'form' ? scene.forms.get(step.form_id)?.shown : null;
  return {
    run_id: run.id,
    flow_id: flowId,
    step: run.step,
    node: run.node,
    status: run.status,
    outcome: run.outcome,
    blocks: flowBlocks(flowId, doc, { step: run.node, path: pathIn(texts, run.path) }, {
      text: texts.text,
      imageUrl: (key) => images[key],
      article: (slug) => articles.has(slug),
      departments: (at) => scene.world.departments(at).map((d) => ({ id: d.id, label: texts.department(d.id, d.label) })),
      form: asks ?? null,
    }),
    can_back: run.status === 'active' && canGoBack(run.path),
    // (Not one that has ended: the widget would go back into it.)
    conversation_id: run.conversationId === scene.endedChat ? null : run.conversationId,
    department_id: run.departmentId,
  };
}
