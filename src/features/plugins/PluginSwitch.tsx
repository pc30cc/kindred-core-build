/**
 * The on/off switch of a connected plugin, or of one store of a plugin that
 * holds several. Switching off asks first and says, plugin by plugin, what
 * stops and what stays (the guide's own words); switching on does not ask.
 * While the plan or the platform forbids switching it on, it looks disabled
 * but can still be reached, and a press says why.
 *
 * Off is not "disconnect": the account, its settings and the menu stay.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import type { PluginAccount, PluginBlockReason } from '../../../shared/plugins/state';
import { GuideList } from './GuideText';
import { usePluginGuide } from './guides';
import { useGuideParams } from './guides/params';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { ConfirmDialog } from './ui';
import { usePluginActions, type SwitchedStore } from './usePlugins';

export function PluginSwitch({ workspaceId, pluginId, accounts, store, isStore = !!store, blockedReason = null, disabled = false, showLabel = true, className }: {
  workspaceId: string;
  pluginId: string;
  /** What the switch is for: every account of the plugin, or one store. */
  accounts: readonly PluginAccount[];
  /** One store of several: only this connection is switched. */
  store?: SwitchedStore;
  /** The assistant reads it; no message goes through it. */
  isStore?: boolean;
  /** Why it cannot be switched on now. Switching off is always allowed. */
  blockedReason?: PluginBlockReason | null;
  disabled?: boolean;
  showLabel?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = store?.label ?? nameOf(pluginId);
  const { words, toastError } = usePluginErrors(nameOf(pluginId));
  const { setEnabled } = usePluginActions(workspaceId, pluginId);
  const [asking, setAsking] = useState(false);

  const mine = store ? accounts.filter((account) => account.connectionId === store.connectionId) : accounts;
  const on = mine.some((account) => !account.paused);
  const held = !on && !!blockedReason;

  const change = (enabled: boolean) => setEnabled.mutate({ enabled, store }, { onSettled: () => setAsking(false) });
  const press = (next: boolean) => {
    if (!next) setAsking(true);
    else if (held) toastError(blockedReason);
    else change(true);
  };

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
        aria-disabled={held || undefined}
        aria-label={t('plugins.switch.label', { name })}
        title={held ? words(blockedReason).title : undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onCheckedChange={press}
      />
      {asking && (
        <SwitchOffDialog
          pluginId={pluginId}
          name={name}
          isStore={isStore}
          again={!blockedReason}
          busy={setEnabled.isPending}
          onConfirm={() => change(false)}
          onClose={() => setAsking(false)}
        />
      )}
    </span>
  );
}

function SwitchOffDialog({ pluginId, name, isStore, again, busy, onConfirm, onClose }: {
  pluginId: string;
  name: string;
  isStore: boolean;
  /** It can be switched on again right away. */
  again: boolean;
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
      description={[
        t(isStore ? 'plugins.switch.confirmBodyStore' : 'plugins.switch.confirmBody'),
        t(again ? 'plugins.switch.again' : 'plugins.switch.notAgain'),
      ].join(' ')}
      confirmLabel={t('plugins.switch.confirm')}
      cancelLabel={t('plugins.switch.cancel')}
      busy={busy}
      onConfirm={onConfirm}
    >
      {guide && <GuideList items={guide.turnOff} />}
    </ConfirmDialog>
  );
}
