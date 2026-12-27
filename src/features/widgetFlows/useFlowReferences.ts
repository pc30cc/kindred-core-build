/** What a flow leans on, as visitors have it now: the forms for the chat, the articles they can open, the departments they can choose, the AI and tickets. */
import { useMemo } from 'react';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { isKBArticleLocked, useKBArticles } from '@/hooks/useKnowledgeBase';
import { useVisitorDepartments } from '@/hooks/useVisitorDepartments';
import { useWidgetForms } from '@/hooks/useWidgetForms';
import { useWidgetSettings, useWidgetWelcome } from '@/hooks/useWidgetSettings';
import { WIDGET_TICKETS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import type { KnownReferences } from './flowDraft';
import type { PreviewWorld } from './previewRun';

export function useFlowReferences(workspaceId: string, language: string) {
  const plan = usePlanAccess(workspaceId);
  const { data: forms } = useWidgetForms(workspaceId);
  const { data: kb } = useKBArticles(workspaceId, undefined, 'published');
  const departments = useVisitorDepartments(workspaceId);
  const { data: welcome } = useWidgetWelcome(workspaceId, language);
  const { data: settings } = useWidgetSettings(workspaceId);

  const chatForms = useMemo(() => forms?.forms.filter((form) => form.placement === 'chat'), [forms]);
  const articles = useMemo(() => kb?.filter((a) => !isKBArticleLocked(a)).map((a) => ({ slug: a.slug, title: a.title })), [kb]);
  const aiPlanned = plan.module('ai_assistant');
  const ai: KnownReferences['ai'] = !aiPlanned ? 'out' : welcome?.ai_answers === false ? 'off' : 'on';
  const attachments = settings?.attachments_enabled === true && plan.feature('widget_attachments');

  const tickets: KnownReferences['tickets'] = !plan.feature(WIDGET_TICKETS_KEY) ? 'out' : (settings?.ticket_mode ?? 'off') === 'off' ? 'off' : 'on';

  const known = useMemo<KnownReferences>(() => ({
    formsPlanned: forms?.available, forms: chatForms, articles: articles?.map((a) => a.slug), departments: departments?.map((d) => d.id), ai, tickets,
  }), [forms, chatForms, articles, departments, ai, tickets]);
  const world = useMemo<Omit<PreviewWorld, 'images'>>(() => ({
    departments: departments ?? [],
    forms: new Map(forms?.available ? (chatForms ?? []).filter((f) => f.enabled).map((f) => [f.id, f.document]) : []),
    attachments, aiAnswers: ai === 'on', tickets: tickets === 'on', articles: new Set(articles?.map((a) => a.slug)),
  }), [departments, forms, chatForms, attachments, ai, tickets, articles]);
  return { known, world, forms: chatForms, articles, departments };
}
