/**
 * The one thing to know about a plugin before its sections: why it stands
 * still, and the button that puts it right. Nothing while all is well.
 */
import { Link } from 'react-router-dom';
import { Clock, Loader2, Lock, PauseCircle, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { useBrandTokens } from '@/lib/brand';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { Notice } from './ui';
import { usePlansWith } from './usePlansWith';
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
  const { state, blockedReason, accounts } = plugin;

  const seePlans = (
    <Button asChild size="sm">
      <Link to={billingPath}>{t('plugins.notice.plans')}</Link>
    </Button>
  );

  if (state === 'locked') return <LockedNotice plugin={plugin} name={name} seePlans={seePlans} />;

  if (state === 'stopped') {
    return (
      <Notice tone="danger" icon={Lock} title={t('plugins.notice.stopped.title', { name })} action={seePlans}>
        <p>{t('plugins.notice.stopped.body')}</p>
      </Notice>
    );
  }

  if (state === 'paused') return <PausedNotice pluginId={plugin.id} name={name} workspaceId={workspaceId} />;

  if (state === 'attention') {
    const problem = accounts.find((account) => !account.paused && account.problem)?.problem ?? null;
    // On its own section the connection says it, beside what puts it right.
    if (!problem || !onOpenConnection) return null;
    const { title, body } = words(problem);
    return (
      <Notice
        tone="warning"
        title={title}
        action={<Button variant="outline" size="sm" onClick={onOpenConnection}>{t('plugins.notice.openConnection')}</Button>}
      >
        <p>{body}</p>
      </Notice>
    );
  }

  if (!blockedReason) return null;
  const { title, body } = words(blockedReason);
  if (state === 'active') {
    return (
      <Notice tone="neutral" title={t('plugins.notice.connectedBlocked.title')}>
        <p>{t('plugins.notice.connectedBlocked.body')}</p>
      </Notice>
    );
  }
  return (
    <Notice tone="neutral" icon={state === 'maintenance' ? Wrench : Clock} title={title}>
      <p>{body}</p>
    </Notice>
  );
}

function LockedNotice({ plugin, name, seePlans }: { plugin: PluginCatalogItem; name: string; seePlans: JSX.Element }) {
  const { t, locale } = useTranslation();
  const plans = usePlansWith()(plugin.planKeys);
  const { supportEmail } = useBrandTokens(locale);
  const title = t('plugins.notice.locked.title', { name });
  if (plans !== null) {
    return (
      <Notice tone="neutral" icon={Lock} title={title} action={seePlans}>
        {plans && <p>{t('plugins.notice.locked.body', { plans })}</p>}
      </Notice>
    );
  }
  return (
    <Notice
      tone="neutral"
      icon={Lock}
      title={title}
      action={
        supportEmail && (
          <Button asChild variant="outline" size="sm">
            <a href={`mailto:${supportEmail}`}>{t('plugins.notice.contactSupport')}</a>
          </Button>
        )
      }
    >
      <p>{t('plugins.notice.locked.bodyNoPlan')}</p>
    </Notice>
  );
}

function PausedNotice({ pluginId, name, workspaceId }: { pluginId: string; name: string; workspaceId: string }) {
  const { t } = useTranslation();
  const { toastError } = usePluginErrors(name);
  const { setEnabled } = usePluginActions(workspaceId, pluginId);
  return (
    <Notice
      tone="neutral"
      icon={PauseCircle}
      title={t('plugins.notice.paused.title', { name })}
      action={
        <Button
          size="sm"
          disabled={setEnabled.isPending}
          onClick={() =>
            setEnabled.mutate(
              { enabled: true },
              { onSuccess: () => toast.success(t('plugins.switch.turnedOn', { name })), onError: toastError },
            )
          }
        >
          {setEnabled.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {t('plugins.switch.turnOn')}
        </Button>
      }
    >
      <p>{t('plugins.notice.paused.body')}</p>
    </Notice>
  );
}
