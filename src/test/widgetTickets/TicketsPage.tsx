/** The section as the widget page holds it: over what the server has, saving through the page's own draft layer. */
import { WidgetTicketsSection } from '@/features/widgetTickets/WidgetTicketsSection';
import { useWidgetSettings } from '@/hooks/useWidgetSettings';
import { useWidgetSettingsDraft } from '@/hooks/useWidgetSettingsDraft';

export function TicketsPage({ workspaceId, planned, language }: { workspaceId: string; planned: boolean; language: string }) {
  const { data } = useWidgetSettings(workspaceId);
  const { live, setFields } = useWidgetSettingsDraft(workspaceId, data);
  return data ? <WidgetTicketsSection workspaceId={workspaceId} settings={live} planned={planned} language={language} onChange={(patch, delay) => setFields(patch, { delay })} /> : null;
}
