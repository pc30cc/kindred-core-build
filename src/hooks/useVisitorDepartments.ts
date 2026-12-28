/** The departments a visitor can choose in the widget; from an older backend all of them. Undefined while that is not known. */
import { useMemo } from 'react';
import { useInboxDepartments } from '@/hooks/useInboxDepartments';
import { useWorkspaceWidgetCatalog } from '@/hooks/useWidgetCatalog';
import { useTranslation } from '@/i18n';

export function useVisitorDepartments(workspaceId: string | undefined): { id: string; label: string }[] | undefined {
  const { locale } = useTranslation();
  const { data: catalog } = useWorkspaceWidgetCatalog(workspaceId, locale);
  const { data: teams } = useInboxDepartments(workspaceId);
  return useMemo(() => (catalog?.booking?.departments ?? (catalog ? teams : undefined))?.map((d) => ({ id: d.id, label: d.name })), [catalog, teams]);
}
