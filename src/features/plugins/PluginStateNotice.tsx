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
import { pluginKindOf } from './panel';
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
  const { t, locale } = useTranslation();
  const { nameOf } = usePluginNames();
  const name = nameOf(plugin.id);
  const { words } = usePluginErrors(name);
  const { supportEmail } = useBrandTokens(locale);
  const { state, blockedReason, accounts } = plugin;
  const kind = pluginKindOf(plugin);

  const plans = usePlansWith()(plugin.planKeys);
  // No plan on sale has it: only our support can add it.
  const getPlan = plans !== null ? (
    <Button asChild size="sm">
      <Link to={billingPath}>{t('plugins.notice.plans')}</Link>
    </Button>
  ) : supportEmail && (
    <Button asChild variant="outline" size="sm">
      <a href={`mailto:${supportEmail}`}>{t('plugins.notice.contactSupport')}</a>
    </Button>
  );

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

  // Why nothing can be connected, replaced or switched on now, and what helps.
  const planLocked = blockedReason === 'plan_locked';
  const reason = blockedReason && words(blockedReason);
  const advice = planLocked && plans === null ? t('plugins.notice.locked.bodyNoPlan') : reason?.body;
  const remedy = planLocked && getPlan;
  const held = reason && (
    <Notice tone="neutral" icon={blockedReason === 'maintenance_mode' ? Wrench : Clock} title={reason.title} action={remedy}>
      <p>{advice}</p>
    </Notice>
  );

  if (state === 'paused') {
    return (
      <Notice
        tone="neutral"
        icon={PauseCircle}
        title={t('plugins.notice.paused.title', { name })}
        action={reason ? remedy : <SwitchOn pluginId={plugin.id} workspaceId={workspaceId} />}
      >
        <p>{reason ? `${reason.title}. ${advice}` : t(kind === 'store' ? 'plugins.notice.paused.bodyStore' : 'plugins.notice.paused.body')}</p>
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

  if (state === 'active' && reason) {
    return (
      <Notice tone="neutral" title={t('plugins.notice.connectedBlocked.title')} action={remedy}>
        <p>{`${reason.title}. ${t(kind === 'store' ? 'plugins.notice.connectedBlocked.bodyStore' : 'plugins.notice.connectedBlocked.body')}`}</p>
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
