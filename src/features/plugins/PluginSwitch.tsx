/**
 * The on/off switch of a connected plugin, or of one store of a plugin that
 * holds several. Switching off asks first and says, plugin by plugin, what
 * stops and what stays (the guide's own words); switching on does not ask.
 *
 * Off is not "disconnect": the account, its settings and the menu stay.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { PluginAccount } from '../../../shared/plugins/state';
import { GuideList } from './GuideText';
import { usePluginGuide } from './guides';
import { useGuideParams } from './guides/params';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { ConfirmDialog } from './ui';
import { usePluginActions } from './usePlugins';

export function PluginSwitch({ workspaceId, pluginId, accounts, store, disabled = false, showLabel = true, className }: {
  workspaceId: string;
  pluginId: string;
  /** What the switch is for: every account of the plugin, or one store. */
  accounts: readonly PluginAccount[];
  /** One store of several: only this connection is switched. */
  store?: { connectionId: string; label: string };
  disabled?: boolean;
  showLabel?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = store?.label ?? nameOf(pluginId);
  const { toastError } = usePluginErrors(nameOf(pluginId));
  const { setEnabled } = usePluginActions(workspaceId, pluginId);
  const [asking, setAsking] = useState(false);

  const mine = store ? accounts.filter((account) => account.connectionId === store.connectionId) : accounts;
  const on = mine.some((account) => !account.paused);

  const change = (enabled: boolean) =>
    setEnabled.mutate(
      { enabled, connectionId: store?.connectionId ?? null },
      {
        onSuccess: () => {
          setAsking(false);
          toast.success(t(enabled ? 'plugins.switch.turnedOn' : 'plugins.switch.turnedOff', { name }));
        },
        onError: (error) => {
          setAsking(false);
          toastError(error);
        },
      },
    );

  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      {showLabel && (
        <span className="text-sm font-medium text-foreground" aria-hidden>
          {t(on ? 'plugins.switch.on' : 'plugins.switch.off')}
        </span>
      )}
      {setEnabled.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
      <Switch
        checked={on}
        disabled={disabled || setEnabled.isPending || mine.length === 0}
        aria-label={t('plugins.switch.label', { name })}
        onCheckedChange={(next) => (next ? change(true) : setAsking(true))}
      />
      {asking && (
        <SwitchOffDialog
          pluginId={pluginId}
          name={name}
          busy={setEnabled.isPending}
          onConfirm={() => change(false)}
          onClose={() => setAsking(false)}
        />
      )}
    </span>
  );
}

function SwitchOffDialog({ pluginId, name, busy, onConfirm, onClose }: {
  pluginId: string;
  name: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { guide } = usePluginGuide(pluginId, useGuideParams(pluginId));
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('plugins.switch.confirmTitle', { name })}
      description={t('plugins.switch.confirmBody')}
      confirmLabel={t('plugins.switch.confirm')}
      cancelLabel={t('plugins.switch.cancel')}
      busy={busy}
      onConfirm={onConfirm}
    >
      {guide && <GuideList items={guide.turnOff} />}
    </ConfirmDialog>
  );
}
