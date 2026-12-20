import { useState } from 'react';
import { Building2, Loader2, Workflow } from 'lucide-react';
import { useWorkspaces } from '@/hooks/useWorkspace';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation } from '@/i18n';
import { WidgetBridgeSettingsPanel } from '@/features/widget-bridge/SettingsPanel';
import { AdminPageHeader } from '@/components/admin/AdminUi';

export default function AdminWidgetBridgePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const workspaces = useWorkspaces();
  const [selected, setSelected] = useState('');
  const owned = (workspaces.data || []).filter(workspace => workspace.owner_id === user?.id);
  const workspace = owned.find(value => value.id === selected) || owned[0];
  return (
    <div className="max-w-6xl space-y-6">
      <AdminPageHeader
        icon={Workflow}
        title={t('widgetBridge.title')}
        description={t('widgetBridge.adminOnly')}
        actions={owned.length > 0 && (
          <label className="flex w-full min-w-0 items-center gap-2 rounded-xl border bg-card px-3 py-1.5 shadow-sm sm:w-auto">
            <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="sr-only">{t('widgetBridge.workspace')}</span>
            <select
              aria-label={t('widgetBridge.workspace')}
              className="h-8 min-w-0 flex-1 bg-transparent text-sm font-medium outline-none sm:w-56"
              value={workspace?.id || ''}
              onChange={event => setSelected(event.target.value)}
            >
              {owned.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}
            </select>
          </label>
        )}
      />
      {workspaces.isPending
        ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t('widgetBridge.loading')}</p>
        : !workspace
          ? <div className="rounded-xl border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">{t('widgetBridge.noWorkspace')}</div>
          : <WidgetBridgeSettingsPanel key={workspace.id} workspaceId={workspace.id} slug={workspace.slug} />}
    </div>
  );
}
