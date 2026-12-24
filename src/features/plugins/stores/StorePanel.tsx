/**
 * The Connection section of a plugin whose shop is connected from the shop's
 * own admin: how to set it up while there is no store, then every connected
 * store. What the three plugins do not share comes from their panels
 * (src/components/plugins/*ConfigPanel.tsx).
 */
import { useEffect, useRef } from 'react';
import { Loader2, PlugZap, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { ErrorState } from '@/pages/app/billing/shared';
import { useGuideParams } from '../guides/params';
import type { PluginPanelProps } from '../panel';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { SetupGuide, type GuideSlots } from '../SetupGuide';
import { Notice } from '../ui';
import type { StoreConnection, StoreProvider } from './api';
import { StoreCard } from './StoreCard';
import { useStores } from './useStores';

/** What a plugin's page gives its panel; on its own, the workspace is enough. */
export type StorePanelProps = Pick<PluginPanelProps, 'workspaceId'> & Partial<PluginPanelProps>;

export function StorePanel({ workspaceId, plugin, canSetUp = true, onChanged, provider, slots, packageFor }: StorePanelProps & {
  provider: StoreProvider;
  /** The live pieces inside the set-up steps: the package, and what else a step asks for. */
  slots: GuideSlots;
  /** The package of our plugin that fits a connected store. */
  packageFor: (store: StoreConnection) => string;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(provider));
  const params = useGuideParams(provider);
  const { stores, entitled, features, loaded, failed, looking, look, refresh } = useStores(workspaceId, provider, onChanged);
  // What only stops new connections, such as maintenance, leaves the connected stores to their owner.
  const stopped = plugin?.state === 'stopped' || !entitled;
  const canConnect = canSetUp && entitled;
  const list = useNextStoreFocus(stores);
  // Each OpenCart store is a connection of its own, and none is looked for in the background.
  const severalStores = provider === 'opencart';

  if (failed) {
    return <ErrorState message={t('plugins.stores.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={look} />;
  }
  if (!loaded) {
    return (
      <div aria-busy>
        <Skeleton className="h-72 rounded-xl" />
      </div>
    );
  }

  const lookAgain = (
    <Button type="button" variant="outline" size="sm" disabled={looking} onClick={look}>
      {looking ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
      {t('plugins.stores.look.action')}
    </Button>
  );

  if (stores.length === 0) {
    if (!canConnect) {
      const { title, body } = words(plugin?.blockedReason ?? 'plan_locked');
      return <Notice tone="neutral" title={title}><p>{body}</p></Notice>;
    }
    return (
      <div className="space-y-4">
        <SetupGuide pluginId={provider} params={params} slots={slots} />
        {severalStores ? (
          <Notice tone="neutral" title={t('plugins.stores.look.title')} action={lookAgain}>
            <p>{t('plugins.stores.look.body')}</p>
          </Notice>
        ) : (
          <Notice tone="info" busy title={t('plugins.stores.waiting.title')}>
            <p>{t('plugins.stores.waiting.body')}</p>
          </Notice>
        )}
      </div>
    );
  }

  return (
    <div ref={list} className="space-y-4">
      {stores.map((store) => (
        <StoreCard
          key={store.id}
          workspaceId={workspaceId}
          provider={provider}
          store={store}
          oneOfSeveral={stores.length > 1}
          features={features}
          stopped={stopped}
          blockedReason={plugin?.blockedReason}
          packagePath={packageFor(store)}
          refresh={refresh}
        />
      ))}
      {severalStores && canConnect && (
        <Panel className="space-y-4 sm:p-5">
          <SectionHeading icon={PlugZap} wrap title={t('plugins.opencart.connect.title')} action={lookAgain} />
          <p className="text-sm leading-relaxed text-muted-foreground">{t('plugins.opencart.connect.body')}</p>
          {slots.download}
        </Panel>
      )}
    </div>
  );
}

/**
 * A store that was disconnected takes the button that had the keyboard with
 * it: the store that is in its place then gets it. The last one leaves that to
 * the page (pagePlace.ts).
 */
function useNextStoreFocus(stores: readonly StoreConnection[]) {
  const list = useRef<HTMLDivElement>(null);
  const shown = useRef<readonly string[]>([]);
  useEffect(() => {
    const gone = shown.current.findIndex((id) => stores.every((store) => store.id !== id));
    shown.current = stores.map((store) => store.id);
    if (gone < 0 || document.activeElement !== document.body) return;
    const cards = list.current?.querySelectorAll<HTMLElement>('[data-store]');
    cards?.[Math.min(gone, cards.length - 1)]?.focus();
  }, [stores]);
  return list;
}
