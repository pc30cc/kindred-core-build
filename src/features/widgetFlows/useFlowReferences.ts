/** What a flow leans on, as visitors have it now: the forms for the chat, the articles they can open, the departments they can choose, and the AI. */
import { useMemo } from 'react';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useInboxDepartments } from '@/hooks/useInboxDepartments';
import { isKBArticleLocked, useKBArticles } from '@/hooks/useKnowledgeBase';
import { useWidgetForms } from '@/hooks/useWidgetForms';
import { useWorkspaceWidgetCatalog } from '@/hooks/useWidgetCatalog';
import { useWidgetSettings, useWidgetWelcome } from '@/hooks/useWidgetSettings';
import { useTranslation } from '@/i18n';
import type { KnownReferences } from './flowDraft';
import type { PreviewWorld } from './previewRun';

export function useFlowReferences(workspaceId: string, language: string) {
  const { locale } = useTranslation();
  const plan = usePlanAccess(workspaceId);
  const { data: forms } = useWidgetForms(workspaceId);
  const { data: kb } = useKBArticles(workspaceId, undefined, 'published');
  const { data: catalog } = useWorkspaceWidgetCatalog(workspaceId, locale);
  const { data: teams } = useInboxDepartments(workspaceId);
  const { data: welcome } = useWidgetWelcome(workspaceId, language);
  const { data: settings } = useWidgetSettings(workspaceId);

  const chatForms = useMemo(() => forms?.forms.filter((form) => form.placement === 'chat'), [forms]);
  const articles = useMemo(() => kb?.filter((a) => !isKBArticleLocked(a)).map((a) => ({ slug: a.slug, title: a.title })), [kb]);
  const departments = useMemo(
    // Those a visitor can choose; from an older backend all of them.
    () => (catalog?.booking?.departments ?? (catalog ? teams : undefined))?.map((d) => ({ id: d.id, label: d.name })),
    [catalog, teams],
  );
  const aiPlanned = plan.module('ai_assistant');
  const ai: KnownReferences['ai'] = !aiPlanned ? 'out' : welcome?.ai_answers === false ? 'off' : 'on';
  const attachments = settings?.attachments_enabled === true && plan.feature('widget_attachments');

  const known = useMemo<KnownReferences>(() => ({
    formsPlanned: forms?.available, forms: chatForms, articles: articles?.map((a) => a.slug), departments: departments?.map((d) => d.id), ai,
  }), [forms, chatForms, articles, departments, ai]);
  const world = useMemo<Omit<PreviewWorld, 'images'>>(() => ({
    departments: departments ?? [],
    forms: new Map(forms?.available ? (chatForms ?? []).filter((f) => f.enabled).map((f) => [f.id, f.document]) : []),
    attachments, aiAnswers: ai === 'on', articles: new Set(articles?.map((a) => a.slug)),
  }), [departments, forms, chatForms, attachments, ai, articles]);
  return { known, world, forms: chatForms, articles, departments };
}
