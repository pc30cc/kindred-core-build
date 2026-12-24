/**
 * Removing a plugin from the workspace: its account is disconnected and what
 * let us in is deleted; its settings and chats are kept
 * (server/services/plugins/lifecycle.ts). It asks first, and says plugin by
 * plugin what ends, what stays and what is left to do on the other side (the
 * guide's own words).
 */
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Panel } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { isPluginConnected, type PluginState } from '../../../shared/plugins/state';
import { GuideList } from './GuideText';
import { usePluginGuide } from './guides';
import { useGuideParams } from './guides/params';
import { usePluginNames } from './pluginNames';
import { ConfirmDialog, EndingButton } from './ui';

export function RemovePlugin({ pluginId, state, removing, onRemove }: {
  pluginId: string;
  state: PluginState;
  removing: boolean;
  /** The page's own request (usePlugins.ts): this section may be gone before its answer is worked through. */
  onRemove: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = nameOf(pluginId);
  const { guide } = usePluginGuide(pluginId, useGuideParams(pluginId));
  const [asking, setAsking] = useState(false);
  // Before an account is connected there is nothing to end: it is only taken out.
  const connected = isPluginConnected(state);
  // Off already, or stopped by the plan: there is no switch to turn off.
  const running = state === 'active' || state === 'attention';

  return (
    <Panel className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 sm:p-5">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="text-sm font-semibold text-foreground">{t('plugins.remove.title')}</h3>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          {t(connected ? 'plugins.remove.body' : 'plugins.remove.bodyNotConnected', { name })}
          {running && ` ${t('plugins.remove.switchOffInstead')}`}
        </p>
      </div>
      <EndingButton size="sm" onClick={() => setAsking(true)}>
        <Trash2 className="h-4 w-4" aria-hidden />
        {t('plugins.remove.action')}
      </EndingButton>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('plugins.remove.confirmTitle', { name })}
        description={t(connected ? 'plugins.remove.confirmBody' : 'plugins.remove.confirmBodyNotConnected')}
        confirmLabel={t('plugins.remove.confirm')}
        cancelLabel={t('plugins.remove.cancel')}
        destructive
        busy={removing}
        onConfirm={() => void onRemove().catch(() => setAsking(false))}
      >
        {connected && guide && <GuideList items={guide.remove} />}
      </ConfirmDialog>
    </Panel>
  );
}
