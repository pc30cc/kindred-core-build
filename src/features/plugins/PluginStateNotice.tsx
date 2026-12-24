/**
 * The one thing to know about a plugin before its sections: why it stands
 * still, and the button that puts it right. Nothing while all is well.
 */
import { Clock, Loader2, Lock, PauseCircle, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { pluginKindOf } from './panel';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { Notice } from './ui';
import { useBlockedReason } from './useBlockedReason';
import { usePluginActions } from './usePlugins';

export function PluginStateNotice({ plugin, workspaceId, billingPath, onOpenConnection }: {
  plugin: PluginCatalogItem;
  workspaceId: string;
  billingPath: string;
  /** Leads to the connection, where a problem is put right; null when it is the section on screen. */
  onOpenConnection: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = nameOf(plugin.id);
  const { words } = usePluginErrors(name);
  const { plans, getPlan, askSupport, reason } = useBlockedReason(plugin, billingPath);
  const { state, blockedReason, accounts, readsHeld } = plugin;
  const kind = pluginKindOf(plugin);

  if (state === 'locked') {
    return (
      <Notice tone="neutral" icon={Lock} title={t('plugins.notice.locked.title', { name })} action={getPlan}>
        {plans === null && <p>{t('plugins.notice.locked.bodyNoPlan')}</p>}
        {plans && <p>{t('plugins.notice.locked.body', { plans })}</p>}
      </Notice>
    );
  }

  if (state === 'stopped') {
    return (
      <Notice tone="danger" icon={Lock} title={t('plugins.notice.stopped.title', { name })} action={getPlan}>
        <p>{t(kind === 'store' ? 'plugins.notice.stopped.bodyStore' : 'plugins.notice.stopped.body')}</p>
      </Notice>
    );
  }

  const held = reason && (
    <Notice tone="neutral" icon={blockedReason === 'maintenance_mode' ? Wrench : Clock} title={reason.title} action={reason.remedy}>
      <p>{reason.body}</p>
    </Notice>
  );

  if (state === 'paused') {
    return (
      <Notice
        tone="neutral"
        icon={PauseCircle}
        title={t('plugins.notice.paused.title', { name })}
        action={reason ? reason.remedy : <SwitchOn pluginId={plugin.id} workspaceId={workspaceId} />}
      >
        <p>{reason ? `${reason.title}. ${reason.body}` : t(kind === 'store' ? 'plugins.notice.paused.bodyStore' : 'plugins.notice.paused.body')}</p>
      </Notice>
    );
  }

  if (state === 'attention') {
    const code = accounts.find((account) => !account.paused && account.problem)?.problem;
    // On its own section the connection says it, beside what puts it right.
    const problem = code && onOpenConnection && words(code);
    return (
      <>
        {problem && (
          <Notice
            tone="warning"
            title={problem.title}
            action={<Button variant="outline" size="sm" onClick={onOpenConnection}>{t('plugins.notice.openConnection')}</Button>}
          >
            <p>{problem.body}</p>
          </Notice>
        )}
        {/* A mailbox says there itself why it cannot be connected again (mail/MailboxProblem.tsx). */}
        {(onOpenConnection || kind !== 'mail') && held}
      </>
    );
  }

  if (state === 'active' && readsHeld) {
    return (
      <Notice tone="neutral" icon={PauseCircle} title={t('plugins.notice.readsHeld.title', { name })} action={askSupport}>
        <p>{reason ? `${reason.title}. ${t('plugins.notice.readsHeld.bodyBlocked')}` : t('plugins.notice.readsHeld.body')}</p>
      </Notice>
    );
  }

  if (state === 'active' && reason) {
    return (
      <Notice tone="neutral" title={t('plugins.notice.connectedBlocked.title')} action={blockedReason === 'plan_locked' && getPlan}>
        <p>{`${reason.title}. ${t('plugins.notice.connectedBlocked.body')}`}</p>
      </Notice>
    );
  }
  return held;
}

function SwitchOn({ pluginId, workspaceId }: { pluginId: string; workspaceId: string }) {
  const { t } = useTranslation();
  const { setEnabled } = usePluginActions(workspaceId, pluginId);
  return (
    <Button size="sm" disabled={setEnabled.isPending} onClick={() => setEnabled.mutate({ enabled: true })}>
      {setEnabled.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {t('plugins.switch.turnOn')}
    </Button>
  );
}
