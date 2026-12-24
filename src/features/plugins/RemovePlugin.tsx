/**
 * Removing a plugin from the workspace: the account is disconnected and its
 * settings are deleted (server/services/plugins/lifecycle.ts). It asks first,
 * and says plugin by plugin what ends, what stays and what is left to do on
 * the other side (the guide's own words).
 */
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Panel } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { toast } from '@/lib/toast';
import { GuideList } from './GuideText';
import { usePluginGuide } from './guides';
import { useGuideParams } from './guides/params';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { ConfirmDialog } from './ui';
import { usePluginActions } from './usePlugins';

export function RemovePlugin({ workspaceId, pluginId, connected, onRemoved }: {
  workspaceId: string;
  pluginId: string;
  /** Before an account is connected there is nothing to end: it is only taken out. */
  connected: boolean;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = nameOf(pluginId);
  const { toastError } = usePluginErrors(name);
  const { remove } = usePluginActions(workspaceId, pluginId);
  const { guide } = usePluginGuide(pluginId, useGuideParams(pluginId));
  const [asking, setAsking] = useState(false);

  const confirm = () =>
    remove.mutate(undefined, {
      onSuccess: () => {
        toast.success(t('plugins.remove.done', { name }));
        onRemoved();
      },
      onError: (error) => {
        setAsking(false);
        toastError(error);
      },
    });

  return (
    <Panel className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 sm:p-5">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="text-sm font-semibold text-foreground">{t('plugins.remove.title')}</h3>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{t(connected ? 'plugins.remove.body' : 'plugins.remove.bodyNotConnected', { name })}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setAsking(true)}
      >
        <Trash2 className="h-4 w-4" aria-hidden />
        {t('plugins.remove.action')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('plugins.remove.confirmTitle', { name })}
        description={t(connected ? 'plugins.remove.confirmBody' : 'plugins.remove.confirmBodyNotConnected')}
        confirmLabel={t('plugins.remove.confirm')}
        cancelLabel={t('plugins.remove.cancel')}
        destructive
        busy={remove.isPending}
        onConfirm={confirm}
      >
        {connected && guide && <GuideList items={guide.remove} />}
      </ConfirmDialog>
    </Panel>
  );
}
